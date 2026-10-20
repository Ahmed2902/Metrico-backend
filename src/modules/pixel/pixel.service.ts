import type { CollectorContext } from './collector-context.js';
import { checkoutProofHash } from '../conversion-delivery/checkout-proof.js';
import { classifyAcquisition } from './acquisition.js';
import { encryptSecret } from '../integrations/integration.utils.js';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { env } from '../../config/env.js';
import { AppError } from '../../errors/app-error.js';
import { pixelJourneyService, type PixelJourneyService } from './journey/pixel-journey.service.js';
import {
  calculatePixelRetentionExpiresAt,
  extractStorefrontAttribution,
  isStorefrontBehaviorCaptureAllowed,
  sanitizeStorefrontUrl,
} from './pixel.privacy.js';
import { PixelRepository } from './pixel.repository.js';
import type {
  PixelDebugBatchInput,
  PixelIngestBatchInput,
  StorefrontEventInput,
} from './pixel.schema.js';
import { ShopifyPixelProvisioner } from './pixel.shopify.js';
import {
  PIXEL_CLEANUP_BATCH_SIZE,
  PIXEL_COLLECTOR_TOKEN_BYTES,
  type StorefrontAttributionInput,
} from './pixel.types.js';

const COLLECTOR_PATH = '/v1/pixel/events';
const TOKEN_PREFIX_LENGTH = 8;
const PROVISIONING_STALE_MS = 15 * 60_000;
const MAX_EVENT_PAST_SKEW_MS = 7 * 24 * 60 * 60_000;
const MAX_EVENT_FUTURE_SKEW_MS = 10 * 60_000;
const REQUIRED_SHOPIFY_SCOPES = ['write_pixels', 'read_pixels', 'read_customer_events'] as const;
type StoreScopedEventInput = Omit<Prisma.StorefrontEventCreateManyInput, 'storeId'>;

function hashCollectorToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

function serializeTokenHash(token: string): string {
  return hashCollectorToken(token).toString('hex');
}

function tokenMatches(token: string, expectedHexHash: string | null | undefined): boolean {
  if (!expectedHexHash) return false;
  const actual = hashCollectorToken(token);
  const expected = Buffer.from(expectedHexHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 1_000);
  return 'Pixel installation failed';
}

function mergeAttribution(event: StorefrontEventInput): StorefrontAttributionInput {
  return {
    ...extractStorefrontAttribution(event.pageUrl),
    ...extractStorefrontAttribution(event.landingPageUrl),
    ...(event.attribution ?? {}),
  };
}

export class PixelService {
  constructor(
    private readonly repository: PixelRepository = new PixelRepository(),
    private readonly shopifyProvisioner: ShopifyPixelProvisioner = new ShopifyPixelProvisioner(),
    private readonly now: () => Date = () => new Date(),
    private readonly journeyService: PixelJourneyService = pixelJourneyService,
  ) {}

  async disconnectShopifyPixel(storeId: string) {
    const operationHash = randomBytes(32).toString('hex');
    await this.repository.beginDisconnect(storeId, operationHash);
    let removed = false;
    try {
      await this.shopifyProvisioner.remove(storeId);
      removed = true;
    } catch {
      // Collection stays disabled even if Shopify is unavailable. Report committed state
      // with a cleanup warning, rather than suggesting the disconnect was rolled back.
    }
    await this.repository.finishDisconnect(storeId, operationHash, removed);
    return { ...(await this.getStatus(storeId)), remotePixelRemoved: removed };
  }

  async installShopifyPixel(storeId: string) {
    const collectorUrl = this.getCollectorUrl();
    let existing = await this.repository.findInstallationForProvisioning(storeId);

    if (existing?.pendingCollectorTokenHash && !existing.lastError) {
      const operationAgeMs = this.now().getTime() - existing.updatedAt.getTime();
      if (operationAgeMs < PROVISIONING_STALE_MS) {
        throw new AppError(
          'A pixel installation is already in progress for this store',
          409,
          'PIXEL_INSTALLATION_IN_PROGRESS',
        );
      }

      const remote = await this.shopifyProvisioner.inspect(storeId);
      const remoteToken =
        typeof remote?.settings?.collectorToken === 'string'
          ? remote.settings.collectorToken
          : null;
      const remoteInstallationId =
        typeof remote?.settings?.installationId === 'string'
          ? remote.settings.installationId
          : null;

      if (
        remote &&
        remoteInstallationId === existing.id &&
        remoteToken &&
        tokenMatches(remoteToken, existing.pendingCollectorTokenHash)
      ) {
        const recovered = await this.repository.finalizeInstallation({
          id: existing.id,
          expectedPendingTokenHash: existing.pendingCollectorTokenHash,
          shopifyWebPixelId: remote.id,
          installedAt: this.now(),
        });
        if (recovered) {
          return {
            ...recovered,
            collectorUrl,
            requiredShopifyScopes: REQUIRED_SHOPIFY_SCOPES,
          };
        }
        throw new AppError(
          'Pixel installation ownership changed during recovery',
          409,
          'PIXEL_INSTALLATION_SUPERSEDED',
        );
      }

      const rollbackStatus = existing.status === 'ACTIVE' ? 'ACTIVE' : 'ERROR';
      const rolledBack = await this.repository.rollbackStagedInstallation(
        existing.id,
        existing.pendingCollectorTokenHash,
        rollbackStatus,
        'Recovered stale pixel provisioning state before retry',
      );
      if (!rolledBack) {
        throw new AppError(
          'Pixel installation ownership changed during recovery',
          409,
          'PIXEL_INSTALLATION_SUPERSEDED',
        );
      }
      existing = await this.repository.findInstallationForProvisioning(storeId);
    }

    const requestedInstallationId = existing?.id ?? randomUUID();
    const collectorToken = randomBytes(PIXEL_COLLECTOR_TOKEN_BYTES).toString('base64url');
    const collectorTokenHash = serializeTokenHash(collectorToken);
    const collectorTokenPrefix = collectorToken.slice(0, TOKEN_PREFIX_LENGTH);
    const hadWorkingInstallation = existing?.status === 'ACTIVE';
    const hadRecoverablePendingCredential = Boolean(
      existing?.pendingCollectorTokenHash && existing.lastError,
    );
    const rollbackStatus = hadWorkingInstallation
      ? ('ACTIVE' as const)
      : existing?.status === 'PROVISIONING' || hadRecoverablePendingCredential
        ? ('PROVISIONING' as const)
        : ('ERROR' as const);

    const staged = await this.repository.stageInstallation({
      id: requestedInstallationId,
      storeId,
      collectorTokenHash,
      collectorTokenPrefix,
      status: hadWorkingInstallation ? 'ACTIVE' : 'PROVISIONING',
    });
    if (!staged) {
      throw new AppError(
        'A pixel installation is already in progress for this store',
        409,
        'PIXEL_INSTALLATION_IN_PROGRESS',
      );
    }
    const installationId = staged.id;

    let webPixel: { id: string };
    try {
      webPixel = await this.shopifyProvisioner.upsert({
        storeId,
        existingWebPixelId: existing?.shopifyWebPixelId ?? staged.shopifyWebPixelId ?? null,
        settings: {
          collectorUrl,
          installationId,
          collectorToken,
        },
      });
    } catch (error) {
      await this.repository
        .rollbackStagedInstallation(
          installationId,
          collectorTokenHash,
          rollbackStatus,
          errorMessage(error),
        )
        .catch(() => undefined);
      throw error;
    }

    try {
      const installation = await this.repository.finalizeInstallation({
        id: installationId,
        expectedPendingTokenHash: collectorTokenHash,
        shopifyWebPixelId: webPixel.id,
        installedAt: this.now(),
      });
      if (!installation) {
        throw new AppError(
          'Pixel installation ownership changed before finalization',
          409,
          'PIXEL_INSTALLATION_SUPERSEDED',
        );
      }

      return {
        ...installation,
        collectorUrl,
        requiredShopifyScopes: REQUIRED_SHOPIFY_SCOPES,
      };
    } catch (error) {
      await this.repository
        .recordInstallationError(installationId, collectorTokenHash, errorMessage(error))
        .catch(() => undefined);
      throw error;
    }
  }

  async getStatus(storeId: string) {
    const installation = await this.repository.findInstallationByStoreId(storeId);
    if (!installation) {
      return {
        status: 'NOT_INSTALLED' as const,
        collectorUrl: this.getCollectorUrl(false),
        requiredShopifyScopes: REQUIRED_SHOPIFY_SCOPES,
      };
    }

    return {
      ...installation,
      collectorUrl: this.getCollectorUrl(false),
      requiredShopifyScopes: REQUIRED_SHOPIFY_SCOPES,
    };
  }

  async ingest(batch: PixelIngestBatchInput, context: CollectorContext = {}) {
    const installation = await this.repository.findInstallationForIngress(batch.installationId);
    const acceptedStatus =
      installation?.status === 'ACTIVE' || installation?.status === 'PROVISIONING';
    const credentialMatches = Boolean(
      installation &&
      (tokenMatches(batch.collectorToken, installation.collectorTokenHash) ||
        tokenMatches(batch.collectorToken, installation.pendingCollectorTokenHash)),
    );
    if (!installation || !acceptedStatus || !credentialMatches) {
      throw new AppError('Pixel collector credentials are invalid', 401, 'PIXEL_UNAUTHORIZED');
    }

    const receivedAt = this.now();
    // Resolve the tenant from the authenticated installation, never from a public payload.
    // Native and Windsor connections share the same consent-gated evidence pipeline.
    // Normal storefront analytics and all five UTMs remain available without an ad connection.
    const advertisingCapture =
      batch.events.some((e) => e.adSharingAllowed) &&
      ((await this.repository.permitsWindsorAdvertisingCapture?.(installation.storeId)) === true ||
        (await this.repository.permitsNativeAdvertisingCapture?.(installation.storeId)) === true);
    for (const event of batch.events) {
      if (!advertisingCapture || !isStorefrontBehaviorCaptureAllowed(event.consentState)) {
        event.adSharingAllowed = false;
        delete event.browserMatch;
        const observed = mergeAttribution(event);
        event.attribution = {
          utmSource: observed.utmSource,
          utmMedium: observed.utmMedium,
          utmCampaign: observed.utmCampaign,
          utmContent: observed.utmContent,
          utmTerm: observed.utmTerm,
        };
        event.pageUrl = sanitizeStorefrontUrl(event.pageUrl) ?? undefined;
        event.landingPageUrl = sanitizeStorefrontUrl(event.landingPageUrl) ?? undefined;
      }
    }
    if (batch.withdrawal) {
      // Privacy-only ingress remains usable after analytics consent is withdrawn. Include the
      // accepted client-clock window so an old in-flight event cannot arrive just after revocation.
      await this.repository.withdrawAdvertisingConsent(
        installation.storeId,
        batch.withdrawal,
        new Date(receivedAt.getTime() + MAX_EVENT_FUTURE_SKEW_MS),
        calculatePixelRetentionExpiresAt(
          receivedAt,
          Math.max(40, env.PIXEL_RAW_EVENT_RETENTION_DAYS),
        ),
      );
    }
    const eligible = batch.events.filter((event) =>
      isStorefrontBehaviorCaptureAllowed(event.consentState),
    );
    const normalized = eligible.map((event) =>
      this.normalizeEvent(event, receivedAt, context, installation.storeId),
    );
    const inserted = await this.repository.insertEvents(
      installation.storeId,
      normalized,
      receivedAt,
    );

    if (eligible.length > 0) {
      const latestEventAt = eligible.reduce((latest, event) => {
        const eventAt = new Date(event.eventAt);
        return eventAt > latest ? eventAt : latest;
      }, new Date(0));
      await this.repository.touchInstallation(installation.id, latestEventAt);
    }

    const sessionIds = [
      ...new Set(
        normalized
          .map((event) => event.sessionId)
          .filter((sessionId): sessionId is string => Boolean(sessionId)),
      ),
    ];
    if (sessionIds.length > 0) {
      await this.journeyService
        .materializeSessions(installation.storeId, sessionIds)
        .catch(() => undefined);
    }

    return {
      received: batch.events.length,
      persisted: inserted,
      duplicates: eligible.length - inserted,
      suppressedForConsent: batch.events.length - eligible.length,
    };
  }

  validateDebug(batch: PixelDebugBatchInput) {
    const receivedAt = this.now();
    const events = batch.events.map((event) => ({
      captureAllowed: isStorefrontBehaviorCaptureAllowed(event.consentState),
      normalized: Object.fromEntries(
        Object.entries(this.normalizeEvent(event, receivedAt)).filter(
          ([key]) => !key.startsWith('browserMatch'),
        ),
      ),
    }));

    return {
      valid: true as const,
      receivedAt,
      events,
    };
  }

  async cleanupExpiredEvents(limit = PIXEL_CLEANUP_BATCH_SIZE) {
    const boundedLimit = Math.min(Math.max(1, Math.trunc(limit)), 10_000);
    const ids = await this.repository.findExpiredEventIds(this.now(), boundedLimit);
    const deleted = await this.repository.deleteEventsByIds(ids);
    await this.repository.cleanupExpiredWithdrawals(this.now(), boundedLimit);
    await this.repository.cleanupMatchEvidence(this.now(), boundedLimit);
    return { selected: ids.length, deleted };
  }

  private normalizeEvent(
    event: StorefrontEventInput,
    receivedAt: Date,
    context: CollectorContext = {},
    storeId?: string,
  ): StoreScopedEventInput {
    const eventAt = new Date(event.eventAt);
    const eventAgeMs = receivedAt.getTime() - eventAt.getTime();
    if (eventAgeMs > MAX_EVENT_PAST_SKEW_MS || eventAgeMs < -MAX_EVENT_FUTURE_SKEW_MS) {
      throw new AppError(
        'Pixel event timestamp is outside the accepted client clock/retry window',
        400,
        'PIXEL_EVENT_TIME_INVALID',
        {
          eventId: event.eventId,
          maxPastSkewMs: MAX_EVENT_PAST_SKEW_MS,
          maxFutureSkewMs: MAX_EVENT_FUTURE_SKEW_MS,
        },
      );
    }

    const attribution = mergeAttribution(event);
    const acquisition = classifyAcquisition({
      ...attribution,
      pageUrl: event.pageUrl,
      landingPageUrl: event.landingPageUrl,
      referrerUrl: event.referrerUrl,
    });
    // A current network observation must not be attached to replayed old events.
    const browserMatch = {
      ...event.browserMatch,
      ...(event.browserMatch?.userAgent && context.clientIp && eventAgeMs <= 5 * 60_000
        ? { clientIp: context.clientIp, clientIpSource: 'COLLECTOR' }
        : {}),
    };
    const permittedMatch =
      isStorefrontBehaviorCaptureAllowed(event.consentState) &&
      eventAgeMs <= 48 * 60 * 60_000 &&
      event.adSharingAllowed &&
      Object.keys(browserMatch).length > 0;

    return {
      eventId: event.eventId,
      eventVersion: event.eventVersion,
      eventName: event.eventName,
      eventAt,
      receivedAt,
      anonymousVisitorId: event.anonymousVisitorId ?? null,
      sessionId: event.sessionId ?? null,
      consentState: event.consentState,
      adSharingAllowed:
        isStorefrontBehaviorCaptureAllowed(event.consentState) && event.adSharingAllowed === true,
      pageUrl: sanitizeStorefrontUrl(event.pageUrl),
      referrerUrl: sanitizeStorefrontUrl(event.referrerUrl),
      landingPageUrl: sanitizeStorefrontUrl(event.landingPageUrl),
      productExternalId: event.productExternalId ?? null,
      variantExternalId: event.variantExternalId ?? null,
      collectionExternalId: event.collectionExternalId ?? null,
      quantity: event.quantity ?? null,
      ...(event.commerceItems ? { commerceItems: event.commerceItems } : {}),
      commerceCurrencyCode: event.commerceCurrencyCode ?? null,
      shopifyCheckoutToken: event.shopifyCheckoutToken ?? null,
      checkoutTokenHash: storeId ? checkoutProofHash(storeId, event.shopifyCheckoutToken) : null,
      shopifyOrderExternalId: event.shopifyOrderExternalId ?? null,
      utmSource: attribution.utmSource ?? null,
      utmMedium: attribution.utmMedium ?? null,
      utmCampaign: attribution.utmCampaign ?? null,
      utmContent: attribution.utmContent ?? null,
      utmTerm: attribution.utmTerm ?? null,
      browserMatchCiphertext: permittedMatch ? encryptSecret(JSON.stringify(browserMatch)) : null,
      browserMatchExpiresAt: permittedMatch
        ? new Date(
            Math.min(
              receivedAt.getTime() + 48 * 60 * 60_000,
              eventAt.getTime() + 48 * 60 * 60_000,
              calculatePixelRetentionExpiresAt(
                receivedAt,
                env.PIXEL_RAW_EVENT_RETENTION_DAYS,
              ).getTime(),
            ),
          )
        : null,
      googleBraidedClickId: attribution.googleBraidedClickId ?? null,
      googleWebBraidedClickId: attribution.googleWebBraidedClickId ?? null,
      acquisitionChannel: acquisition.channel,
      acquisitionProvider: acquisition.provider,
      acquisitionBasis: acquisition.basis,
      acquisitionPaid: acquisition.paid,
      acquisitionVersion: acquisition.version,
      metaClickId: attribution.metaClickId ?? null,
      googleClickId: attribution.googleClickId ?? null,
      tiktokClickId: attribution.tiktokClickId ?? null,
      metaCampaignExternalId: attribution.metaCampaignExternalId ?? null,
      metaAdSetExternalId: attribution.metaAdSetExternalId ?? null,
      metaAdExternalId: attribution.metaAdExternalId ?? null,
      tiktokCampaignExternalId: attribution.tiktokCampaignExternalId ?? null,
      tiktokAdGroupExternalId: attribution.tiktokAdGroupExternalId ?? null,
      tiktokAdExternalId: attribution.tiktokAdExternalId ?? null,
      tiktokCreativeExternalId: attribution.tiktokCreativeExternalId ?? null,

      retentionExpiresAt: calculatePixelRetentionExpiresAt(
        receivedAt,
        env.PIXEL_RAW_EVENT_RETENTION_DAYS,
      ),
    };
  }

  private getCollectorUrl(): string;
  private getCollectorUrl(required: true): string;
  private getCollectorUrl(required: false): string | null;
  private getCollectorUrl(required = true): string | null {
    if (env.PIXEL_COLLECTOR_URL) return env.PIXEL_COLLECTOR_URL;
    if (env.APP_URL) return new URL(COLLECTOR_PATH, env.APP_URL).toString();
    if (!required) return null;
    throw new AppError(
      'APP_URL or PIXEL_COLLECTOR_URL must be configured before installing Metrico Pixel',
      500,
      'PIXEL_COLLECTOR_URL_MISSING',
    );
  }
}

export const pixelService = new PixelService();
