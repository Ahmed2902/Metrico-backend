import { env } from '../../config/env.js';
import { AppError } from '../../errors/app-error.js';
import { InFlightCoalescer } from '../../lib/in-flight-coalescer.js';
import { logger } from '../../lib/logger.js';
import { auditService, type AuditService } from '../audit/index.js';
import { AD_PROVIDERS, connectionFor, isConnectedStatus } from '../ad-connections/index.js';
import {
  STRIDE_PLAN_CATALOG,
  V1_TRIAL_DAYS,
  type V1AdProvider,
  type V1BillingPlan,
} from './billing.catalog.js';
import { billingRepository, type BillingRepository } from './billing.repository.js';
import {
  shopifyAppPricingClient,
  type ShopifyAppPricingClient,
  type ShopifyAppPricingSubscription,
} from './shopify-app-pricing.client.js';

export { V1_TRIAL_DAYS } from './billing.catalog.js';
export type { V1AdProvider, V1BillingPlan } from './billing.catalog.js';
export type V1Entitlement =
  | 'PRODUCT_ADS'
  | 'READ_ONLY_MCP'
  | 'MULTI_AD_CHANNEL'
  | 'CROSS_CHANNEL_INTELLIGENCE'
  | 'VISITOR_JOURNEYS'
  | 'ADVANCED_ATTRIBUTION';

const planCatalog = STRIDE_PLAN_CATALOG;

function internalTrialEnd(startedAt: Date) {
  return new Date(startedAt.getTime() + V1_TRIAL_DAYS * 24 * 60 * 60 * 1000);
}

function dateOrNull(value: string | null | undefined) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function moneyCents(value: string | undefined): number | null {
  if (!value || !/^\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const amount = Number(value);
  if (!Number.isFinite(amount)) return null;
  return Math.round(amount * 100);
}

export class BillingService {
  private readonly verificationReads = new InFlightCoalescer(250);

  constructor(
    private readonly appPricing: ShopifyAppPricingClient = shopifyAppPricingClient,
    private readonly repository: BillingRepository = billingRepository,
    private readonly audit: Pick<AuditService, 'recordQuietly'> = auditService,
  ) {}

  async ensureSubscription(storeId: string, now = new Date()) {
    let subscription = await this.repository.findSubscription(storeId);
    if (!subscription) {
      const appPricingEnabled = this.appPricing.isEnabled();
      subscription = await this.repository.createSubscription(
        appPricingEnabled
          ? {
              storeId,
              selectedPlan: 'ESSENTIALS',
              status: 'EXPIRED',
              provider: 'SHOPIFY',
              trialStartedAt: now,
              trialEndsAt: now,
            }
          : {
              storeId,
              selectedPlan: 'ESSENTIALS',
              status: 'TRIALING',
              provider: 'INTERNAL',
              trialStartedAt: now,
              trialEndsAt: internalTrialEnd(now),
            },
      );
    }

    if (
      !this.appPricing.isEnabled() &&
      subscription.provider === 'INTERNAL' &&
      subscription.status === 'TRIALING' &&
      subscription.trialEndsAt <= now
    ) {
      subscription = await this.repository.updateSubscription(storeId, { status: 'EXPIRED' });
    }
    return subscription;
  }

  async readLocal(storeId: string, now = new Date()) {
    const subscription = await this.ensureSubscription(storeId, now);
    return this.presentSubscription(
      subscription,
      now,
      this.appPricing.isEnabled() && this.verificationIsStale(subscription, now),
    );
  }

  async read(
    storeId: string,
    now = new Date(),
    options: { fresh?: boolean; failOnVerificationError?: boolean } = {},
  ) {
    let subscription = await this.ensureSubscription(storeId, now);
    let verificationStale = false;

    if (this.appPricing.isEnabled()) {
      const shouldVerify = options.fresh === true || this.verificationIsStale(subscription, now);

      if (shouldVerify) {
        try {
          subscription = await this.verifyShopifySubscription(storeId, now, options.fresh === true);
        } catch (error) {
          if (
            error instanceof AppError &&
            (error.code === 'SHOPIFY_PLAN_CONFIGURATION_MISMATCH' ||
              error.code === 'SHOPIFY_PLAN_UNRECOGNIZED')
          )
            throw error;
          if (options.failOnVerificationError || !subscription.lastVerifiedAt) throw error;
          verificationStale = true;
          logger.warn(
            {
              storeId,
              lastVerifiedAt: subscription.lastVerifiedAt,
              error: error instanceof Error ? error.message : String(error),
            },
            'Shopify billing verification failed; using last verified subscription state',
          );
        }
      }
    }

    return this.presentSubscription(subscription, now, verificationStale);
  }

  async portal(storeId: string) {
    if (!this.appPricing.isEnabled()) {
      return {
        mode: 'INTERNAL_TRIAL' as const,
        url: null,
        message:
          'Shopify App Pricing is not enabled yet. This store is using the pre-launch internal trial.',
      };
    }

    const store = await this.repository.findStoreDomain(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');

    return {
      mode: 'SHOPIFY_APP_PRICING' as const,
      url: this.appPricing.planSelectionUrl(store.myshopifyDomain),
      message: 'Plan selection, upgrade, downgrade, trial and payment are managed by Shopify.',
    };
  }

  async refreshFromShopify(storeId: string) {
    if (!this.appPricing.isEnabled()) return this.read(storeId);
    return this.read(storeId, new Date(), { fresh: true, failOnVerificationError: true });
  }

  async selectPlan(storeId: string, selectedPlan: V1BillingPlan) {
    await this.ensureSubscription(storeId);
    if (this.appPricing.isEnabled()) {
      const portal = await this.portal(storeId);
      throw new AppError(
        'Plan changes are managed on Shopify’s hosted pricing page.',
        409,
        'SHOPIFY_PRICING_MANAGED',
        { plan: selectedPlan, planSelectionUrl: portal.url },
      );
    }

    await this.repository.updateSubscription(storeId, { selectedPlan });
    return this.read(storeId);
  }

  async selectEssentialsAdProvider(storeId: string, provider: V1AdProvider) {
    const billing = await this.requireActive(storeId);
    if (billing.entitlements.maxAdChannels === null) {
      throw new AppError(
        'Your plan includes every advertising channel, so no selection is needed.',
        409,
        'PLAN_CHANNEL_SELECTION_NOT_REQUIRED',
      );
    }

    const connections = await this.connectedProviders(storeId);
    if (!connections.includes(provider)) {
      throw new AppError(
        'Choose an advertising channel that is already connected to this store.',
        400,
        'PLAN_CHANNEL_NOT_CONNECTED',
        { provider, connectedProviders: connections },
      );
    }

    await this.repository.updateSubscription(storeId, { essentialsAdProvider: provider });
    return this.read(storeId);
  }

  async confirmAdProvider(storeId: string, provider: V1AdProvider) {
    const billing = await this.requireActive(storeId);
    if (billing.entitlements.maxAdChannels === null) return billing;

    const current = await this.repository.findSubscription(storeId);
    if (!current) throw new AppError('Subscription not found', 404, 'SUBSCRIPTION_NOT_FOUND');
    if (current.essentialsAdProvider && current.essentialsAdProvider !== provider) {
      throw await this.adChannelLimitError(storeId, provider, [
        current.essentialsAdProvider,
        provider,
      ]);
    }
    if (!current.essentialsAdProvider) {
      await this.repository.updateSubscription(storeId, { essentialsAdProvider: provider });
    }
    return this.read(storeId);
  }

  async requireActive(storeId: string) {
    const now = new Date();
    let billing = await this.readLocal(storeId, now);

    if (this.appPricing.isEnabled()) {
      const store = await this.repository.findShopifyConnectionStatus(storeId);
      if (store?.shopifyConnection?.status !== 'ACTIVE') {
        throw new AppError(
          'Reopen the installed Metrico app from Shopify Admin.',
          402,
          'SHOPIFY_INSTALL_REQUIRED',
        );
      }
      if (billing.verification.stale || billing.provider !== 'SHOPIFY') {
        billing = await this.read(storeId, now, {
          failOnVerificationError: true,
        });
      }
    }

    if (!billing.accessActive) {
      const portal = await this.portal(storeId);
      throw new AppError(
        'Your Metrico trial or subscription is not active. Choose a plan to continue using paid features.',
        402,
        'SUBSCRIPTION_REQUIRED',
        {
          selectedPlan: billing.selectedPlan,
          trialEndsAt: billing.trial.endsAt,
          planSelectionUrl: portal.url,
        },
      );
    }
    return billing;
  }

  async requireEntitlement(storeId: string, entitlement: V1Entitlement) {
    const billing = await this.requireActive(storeId);
    const allowed =
      entitlement === 'PRODUCT_ADS'
        ? billing.entitlements.productAds
        : entitlement === 'READ_ONLY_MCP'
          ? billing.entitlements.readOnlyMcp
          : entitlement === 'MULTI_AD_CHANNEL'
            ? billing.entitlements.maxAdChannels === null || billing.entitlements.maxAdChannels > 1
            : entitlement === 'CROSS_CHANNEL_INTELLIGENCE'
              ? billing.entitlements.crossChannelIntelligence
              : entitlement === 'VISITOR_JOURNEYS'
                ? billing.entitlements.visitorJourneys
                : billing.entitlements.advancedAttribution;
    if (!allowed) {
      const portal = await this.portal(storeId);
      throw new AppError('This feature requires the Pro plan.', 403, 'PLAN_UPGRADE_REQUIRED', {
        entitlement,
        currentPlan: billing.effectivePlan,
        requiredPlan: 'PRO',
        planSelectionUrl: portal.url,
      });
    }
    return billing;
  }

  async requireAdProvider(storeId: string, provider: V1AdProvider) {
    const billing = await this.requireActive(storeId);
    if (billing.entitlements.maxAdChannels === null) return billing;

    const connections = await this.connectedProviders(storeId);
    let selected = billing.essentialsAdProvider as V1AdProvider | null;

    if (!selected && connections.length === 1) {
      selected = connections[0]!;
      await this.repository.updateSubscription(storeId, { essentialsAdProvider: selected });
    }

    if (!selected && connections.length > 1) {
      const portal = await this.portal(storeId);
      throw new AppError(
        'Essentials includes one advertising channel. Choose which connected channel should remain active in Metrico.',
        409,
        'PLAN_CHANNEL_SELECTION_REQUIRED',
        { connectedProviders: connections, planSelectionUrl: portal.url },
      );
    }

    if (selected && selected !== provider) {
      throw await this.adChannelLimitError(storeId, provider, connections);
    }

    if (!selected && connections.length === 1 && connections[0] !== provider) {
      throw await this.adChannelLimitError(storeId, provider, connections);
    }

    return billing;
  }

  async requireAdProviderReadOnly(storeId: string, provider: V1AdProvider) {
    const billing = await this.requireActive(storeId);
    if (billing.entitlements.maxAdChannels === null) return billing;

    const connections = await this.connectedProviders(storeId);
    const selected = billing.essentialsAdProvider as V1AdProvider | null;

    if (!selected && connections.length > 1) {
      const portal = await this.portal(storeId);
      throw new AppError(
        'Essentials includes one advertising channel. Choose which connected channel should remain active in Metrico.',
        409,
        'PLAN_CHANNEL_SELECTION_REQUIRED',
        { connectedProviders: connections, planSelectionUrl: portal.url },
      );
    }

    if (selected && selected !== provider) {
      throw await this.adChannelLimitError(storeId, provider, connections);
    }

    if (!selected && connections.length === 1 && connections[0] !== provider) {
      throw await this.adChannelLimitError(storeId, provider, connections);
    }

    return billing;
  }

  private verificationIsStale(
    subscription: Awaited<ReturnType<BillingService['ensureSubscription']>>,
    now: Date,
  ) {
    return (
      subscription.provider !== 'SHOPIFY' ||
      !subscription.lastVerifiedAt ||
      now.getTime() - subscription.lastVerifiedAt.getTime() >=
        env.SHOPIFY_BILLING_VERIFY_TTL_SECONDS * 1000
    );
  }

  private presentSubscription(
    subscription: Awaited<ReturnType<BillingService['ensureSubscription']>>,
    now: Date,
    verificationStale: boolean,
  ) {
    const internalTrialActive =
      !this.appPricing.isEnabled() &&
      subscription.provider === 'INTERNAL' &&
      subscription.status === 'TRIALING' &&
      subscription.trialEndsAt > now;
    const shopifyTrialActive =
      subscription.provider === 'SHOPIFY' &&
      subscription.status === 'ACTIVE' &&
      subscription.trialEndsAt > now;
    const trialActive = internalTrialActive || shopifyTrialActive;
    const paidActive =
      subscription.status === 'ACTIVE' &&
      (!this.appPricing.isEnabled() || subscription.provider === 'SHOPIFY');
    const effectivePlan: V1BillingPlan = internalTrialActive ? 'PRO' : subscription.selectedPlan;
    const plan = planCatalog[effectivePlan];

    return {
      status: subscription.status,
      provider: subscription.provider,
      selectedPlan: subscription.selectedPlan,
      effectivePlan,
      essentialsAdProvider: subscription.essentialsAdProvider,
      trial: {
        active: trialActive,
        startedAt: subscription.trialStartedAt,
        endsAt: subscription.trialEndsAt,
        days: V1_TRIAL_DAYS,
        grantsProEntitlements: trialActive && effectivePlan === 'PRO',
      },
      accessActive: trialActive || paidActive,
      currentPeriodEndsAt: subscription.currentPeriodEndsAt,
      cancelAtEndOfCycle: subscription.cancelAtEndOfCycle,
      shopifyPlanHandle: subscription.shopifyPlanHandle,
      plans: Object.values(planCatalog),
      verification: {
        source: this.appPricing.isEnabled() ? 'SHOPIFY_PARTNER_API' : 'INTERNAL',
        lastVerifiedAt: subscription.lastVerifiedAt,
        stale: verificationStale,
      },
      entitlements: {
        maxSeats: plan.maxSeats,
        maxAdChannels: plan.maxAdChannels,
        recommendationLimit: plan.recommendationLimit,
        sessionExplorer: plan.sessionExplorer,
        storefrontFunnels: plan.storefrontFunnels,
        productAds: plan.productAds,
        inventoryIntelligence: plan.inventoryIntelligence,
        commerceIntelligence: plan.commerceIntelligence,
        weeklyBriefs: plan.weeklyBriefs,
        readOnlyMcp: plan.readOnlyMcp,
        visitorJourneys: plan.visitorJourneys,
        advancedAttribution: plan.advancedAttribution,
        crossChannelIntelligence: plan.crossChannelIntelligence,
        serverSideConversions: plan.serverSideConversions,
      },
    };
  }

  private verifyShopifySubscription(storeId: string, now: Date, force: boolean) {
    return this.verificationReads.run(storeId, async () => {
      const current = await this.ensureSubscription(storeId, now);
      if (!force && !this.verificationIsStale(current, now)) return current;
      const updated = await this.syncShopifySubscription(storeId, current, now);
      // Shopify, not a person in Metrico, changed the plan or its status: say so in the audit history.
      if (updated && (updated.status !== current.status || updated.selectedPlan !== current.selectedPlan)) {
        await this.audit.recordQuietly({
          storeId,
          action: 'billing.subscription_updated',
          summary: `Shopify subscription is now ${String(updated.selectedPlan).toLowerCase()}, ${String(updated.status).toLowerCase()}`,
          targetType: 'subscription',
          metadata: { plan: updated.selectedPlan, status: updated.status, previousPlan: current.selectedPlan, previousStatus: current.status },
          idempotencyKey: `subscription:${storeId}:${updated.status}:${updated.selectedPlan}:${updated.lastVerifiedAt?.toISOString() ?? ''}`,
        });
      }
      return updated;
    });
  }

  private async connectedProviders(storeId: string): Promise<V1AdProvider[]> {
    const store = await this.repository.findAdConnections(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');

    return AD_PROVIDERS.filter((provider) => isConnectedStatus(connectionFor(store, provider)?.status));
  }

  private async adChannelLimitError(
    storeId: string,
    requestedProvider: V1AdProvider,
    connectedProviders: V1AdProvider[],
  ) {
    const portal = await this.portal(storeId);
    return new AppError(
      'Essentials includes one advertising channel. Choose the existing channel or upgrade to Pro.',
      403,
      'PLAN_AD_CHANNEL_LIMIT',
      {
        currentPlan: 'ESSENTIALS',
        maxAdChannels: 1,
        requestedProvider,
        connectedProviders,
        planSelectionUrl: portal.url,
      },
    );
  }

  private async syncShopifySubscription(
    storeId: string,
    current: Awaited<ReturnType<BillingService['ensureSubscription']>>,
    now: Date,
  ) {
    const store = await this.repository.findStoreForShopifySync(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');

    // Every result belongs to the connection generation read before the provider call.
    // Fence negative and invalid-contract writes as well as successful grants.
    const verificationWhere = {
      storeId,
      lastVerifiedAt: current.lastVerifiedAt,
      store: {
        shopifyConnection: {
          is: store.shopifyConnection
            ? {
                status: store.shopifyConnection.status,
                installedAt: store.shopifyConnection.installedAt,
              }
            : null,
        },
      },
    };

    const remote =
      store.shopifyConnection?.status === 'ACTIVE'
        ? await this.appPricing.activeSubscription(store.shopifyShopId)
        : null;
    if (!remote) {
      return this.repository.updateSubscriptionFenced(verificationWhere, {
        provider: 'SHOPIFY',
        status:
          current.provider === 'SHOPIFY' && current.status === 'ACTIVE' ? 'CANCELED' : 'EXPIRED',
        currentPeriodEndsAt: null,
        canceledAt:
          current.provider === 'SHOPIFY' && current.status === 'ACTIVE'
            ? now
            : current.canceledAt,
        shopifyAppSubscriptionId: null,
        shopifyPlanHandle: null,
        cancelAtEndOfCycle: false,
        lastVerifiedAt: now,
      });
    }

    let selectedPlan: V1BillingPlan;
    try {
      if (
        remote.shop.id !== store.shopifyShopId ||
        remote.shop.myshopifyDomain.toLowerCase() !== store.myshopifyDomain.toLowerCase()
      ) {
        throw new AppError(
          'Shopify billing returned a contract for a different store.',
          503,
          'SHOPIFY_PLAN_CONFIGURATION_MISMATCH',
        );
      }
      selectedPlan = this.planFromRemote(remote);
    } catch (error) {
      if (
        error instanceof AppError &&
        (error.code === 'SHOPIFY_PLAN_CONFIGURATION_MISMATCH' ||
          error.code === 'SHOPIFY_PLAN_UNRECOGNIZED')
      ) {
        // A deterministic invalid contract must revoke the cached grant even when a scheduled
        // reconciliation is the caller. Transient Partner API errors keep their existing policy.
        await this.repository.updateSubscriptionFenced(verificationWhere, {
          provider: 'SHOPIFY',
          status: 'EXPIRED',
          trialEndsAt: now,
          currentPeriodEndsAt: null,
          lastVerifiedAt: now,
        });
      }
      throw error;
    }
    const trialEndsAt = dateOrNull(remote.trialEndsAt) ?? now;
    const currentPeriodEndsAt =
      dateOrNull(remote.currentBillingCycle?.endTime) ?? (trialEndsAt > now ? trialEndsAt : null);

    // Do not resurrect a grant from a Partner API request that started before an
    // uninstall/reinstall completed while the request was in flight.
    return this.repository.updateSubscriptionFenced(verificationWhere, {
      provider: 'SHOPIFY',
      selectedPlan,
      status: 'ACTIVE',
      trialStartedAt:
        current.provider === 'SHOPIFY' && current.lastVerifiedAt ? current.trialStartedAt : now,
      trialEndsAt,
      currentPeriodEndsAt,
      canceledAt: null,
      shopifyAppSubscriptionId: remote.legacySubscriptionId,
      shopifyPlanHandle: this.remotePlanHandle(remote),
      cancelAtEndOfCycle: remote.cancelAtEndOfCycle,
      lastVerifiedAt: now,
    });
  }

  private remotePlanItem(remote: ShopifyAppPricingSubscription) {
    const handles = this.appPricing.planHandles();
    return (
      remote.items.find(
        (item) => item.handle === handles.ESSENTIALS || item.handle === handles.PRO,
      ) ?? null
    );
  }

  private remotePlanHandle(remote: ShopifyAppPricingSubscription) {
    return this.remotePlanItem(remote)?.handle ?? null;
  }

  private planFromRemote(remote: ShopifyAppPricingSubscription): V1BillingPlan {
    const item = this.remotePlanItem(remote);
    const handles = this.appPricing.planHandles();
    const selectedPlan: V1BillingPlan | null =
      item?.handle === handles.ESSENTIALS
        ? 'ESSENTIALS'
        : item?.handle === handles.PRO
          ? 'PRO'
          : null;

    if (!selectedPlan || !item) {
      throw new AppError(
        'Shopify returned an active Metrico subscription with an unrecognized plan handle.',
        503,
        'SHOPIFY_PLAN_UNRECOGNIZED',
        { handles: remote.items.map((remoteItem) => remoteItem.handle).filter(Boolean) },
      );
    }

    const expected = planCatalog[selectedPlan];
    const expectedCents = Math.round(expected.monthlyUsd * 100);
    const actualCents = moneyCents(item.price.amount);
    // activeSubscription establishes the merchant's active contract. price.active only
    // identifies the current catalog price; Shopify sets it false when a price is replaced.
    // Retired prices remain valid here only if every launch-contract check still matches.
    // https://shopify.dev/docs/api/partner/latest/objects/FlatRatePrice#field-active
    // Shopify confirms no-charge approvals through this live Partner API contract:
    // a configured paid-plan handle has an effective price of zero. Staff/review
    // stores need not have shop.plan.partnerDevelopment=true, so billing must not
    // depend on a separate Admin API development-store check.
    // https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing#find-no-charge-subscriptions
    const contractMatches =
      remote.billingPeriod === expected.billingPeriod &&
      item.price.__typename === 'FlatRatePrice' &&
      item.price.currency === expected.currency &&
      (actualCents === expectedCents || actualCents === 0) &&
      remote.items.length === 1;

    if (!contractMatches) {
      throw new AppError(
        'Shopify App Pricing configuration does not match Metrico’s launch pricing contract.',
        503,
        'SHOPIFY_PLAN_CONFIGURATION_MISMATCH',
        {
          plan: selectedPlan,
          expected: {
            amount: expected.monthlyUsd.toFixed(2),
            currency: expected.currency,
            billingPeriod: expected.billingPeriod,
          },
          actual: {
            amount: item.price.amount ?? null,
            currency: item.price.currency,
            billingPeriod: remote.billingPeriod,
            priceType: item.price.__typename,
            active: item.price.active,
          },
        },
      );
    }

    return selectedPlan;
  }
}

export const billingService = new BillingService();

