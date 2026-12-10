import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShopifyAppPricingClient } from '../../../src/modules/billing/shopify-app-pricing.client.js';

const subscriptionRepository = vi.hoisted(() => ({
  findUnique: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
}));
const storeRepository = vi.hoisted(() => ({
  findUnique: vi.fn(),
}));

vi.mock('../../../src/lib/prisma.js', () => ({
  prisma: {
    storeSubscription: subscriptionRepository,
    store: storeRepository,
  },
}));

import { BillingService, V1_TRIAL_DAYS } from '../../../src/modules/billing/billing.service.js';

const storeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const startedAt = new Date('2026-09-01T12:00:00.000Z');
const trialEndsAt = new Date(startedAt.getTime() + V1_TRIAL_DAYS * 24 * 60 * 60 * 1000);

function internalTrial(overrides: Record<string, unknown> = {}) {
  return {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    storeId,
    selectedPlan: 'ESSENTIALS',
    status: 'TRIALING',
    provider: 'INTERNAL',
    essentialsAdProvider: null,
    trialStartedAt: startedAt,
    trialEndsAt,
    currentPeriodEndsAt: null,
    canceledAt: null,
    cancelAtEndOfCycle: false,
    shopifyAppSubscriptionId: null,
    shopifyPlanHandle: null,
    lastVerifiedAt: null,
    createdAt: startedAt,
    updatedAt: startedAt,
    ...overrides,
  };
}

function shopifyActive(overrides: Record<string, unknown> = {}) {
  return internalTrial({
    provider: 'SHOPIFY',
    status: 'ACTIVE',
    trialStartedAt: new Date('2026-08-01T00:00:00.000Z'),
    trialEndsAt: new Date('2026-08-15T00:00:00.000Z'),
    currentPeriodEndsAt: new Date('2026-10-01T00:00:00.000Z'),
    shopifyAppSubscriptionId: 'gid://shopify/AppSubscription/1',
    shopifyPlanHandle: 'essentials',
    ...overrides,
  });
}

const internalPricing = {
  isEnabled: vi.fn(() => false),
} as unknown as ShopifyAppPricingClient;

describe('BillingService internal trial expiry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps access active before the 14-day trial boundary', async () => {
    const subscription = internalTrial();
    subscriptionRepository.findUnique.mockResolvedValue(subscription);

    const result = await new BillingService(internalPricing).read(
      storeId,
      new Date(trialEndsAt.getTime() - 1),
    );

    expect(subscriptionRepository.update).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: 'TRIALING',
      effectivePlan: 'PRO',
      accessActive: true,
      trial: { active: true, days: 14, grantsProEntitlements: true },
      plans: [
        expect.objectContaining({ code: 'ESSENTIALS', monthlyUsd: 34.99 }),
        expect.objectContaining({ code: 'PRO', monthlyUsd: 49.99 }),
      ],
    });
  });

  it('expires an internal trial exactly at its end timestamp', async () => {
    const subscription = internalTrial();
    const expired = internalTrial({ status: 'EXPIRED', updatedAt: trialEndsAt });
    subscriptionRepository.findUnique.mockResolvedValue(subscription);
    subscriptionRepository.update.mockResolvedValue(expired);

    const result = await new BillingService(internalPricing).read(storeId, trialEndsAt);

    expect(subscriptionRepository.update).toHaveBeenCalledWith({
      where: { storeId },
      data: { status: 'EXPIRED' },
    });
    expect(result).toMatchObject({
      status: 'EXPIRED',
      effectivePlan: 'ESSENTIALS',
      accessActive: false,
      trial: { active: false, endsAt: trialEndsAt, grantsProEntitlements: false },
    });
  });

  it('blocks paid features after an expired internal trial', async () => {
    subscriptionRepository.findUnique.mockResolvedValue(
      internalTrial({ status: 'EXPIRED', updatedAt: trialEndsAt }),
    );

    await expect(new BillingService(internalPricing).requireActive(storeId)).rejects.toMatchObject({
      statusCode: 402,
      code: 'SUBSCRIPTION_REQUIRED',
    });

    expect(subscriptionRepository.update).not.toHaveBeenCalled();
  });
});

describe('BillingService request-path Shopify verification', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeRepository.findUnique.mockResolvedValue({ shopifyShopId: 'gid://shopify/Shop/1', myshopifyDomain: 'example.myshopify.com', shopifyConnection: { status: 'ACTIVE' } });
  });

  it('coalesces stale authorization checks and blocks access when Shopify canceled the contract', async () => {
    const stale = shopifyActive({ lastVerifiedAt: new Date('2026-09-19T07:00:00.000Z') });
    subscriptionRepository.findUnique.mockResolvedValue(stale);
    subscriptionRepository.update.mockImplementation(async ({ data }) => ({ ...stale, ...data }));
    const activeSubscription = vi.fn().mockResolvedValue(null);
    const client = {
      isEnabled: () => true, activeSubscription,
      planSelectionUrl: () => 'https://admin.shopify.com/example',
    } as unknown as ShopifyAppPricingClient;
    const service = new BillingService(client);
    const results = await Promise.allSettled(Array.from({ length: 3 }, () => service.requireActive(storeId)));
    expect(results.every((result) => result.status === 'rejected' && result.reason.code === 'SUBSCRIPTION_REQUIRED')).toBe(true);
    expect(activeSubscription).toHaveBeenCalledTimes(1);
    expect(subscriptionRepository.update).toHaveBeenCalledTimes(1);
  });

  it('does not authorize stale active access during a Partner API outage', async () => {
    subscriptionRepository.findUnique.mockResolvedValue(shopifyActive({ lastVerifiedAt: new Date(0) }));
    const unavailable = new Error('Partner API unavailable');
    const client = { isEnabled: () => true, activeSubscription: vi.fn().mockRejectedValue(unavailable) } as unknown as ShopifyAppPricingClient;
    await expect(new BillingService(client).requireActive(storeId)).rejects.toBe(unavailable);
    expect(subscriptionRepository.update).not.toHaveBeenCalled();
  });

  it('still blocks for first verification when Shopify has never been verified locally', async () => {
    const neverVerified = shopifyActive({ lastVerifiedAt: null });
    const verifiedAt = new Date('2026-09-20T08:00:00.000Z');
    const verified = shopifyActive({ lastVerifiedAt: verifiedAt });
    subscriptionRepository.findUnique.mockResolvedValue(neverVerified);
    subscriptionRepository.update.mockResolvedValue(verified);

    const activeSubscription = vi.fn().mockResolvedValue({
      shop: { id: 'gid://shopify/Shop/1', myshopifyDomain: 'example.myshopify.com' },
      billingPeriod: 'EVERY_30_DAYS',
      cancelAtEndOfCycle: false,
      trialEndsAt: null,
      currentBillingCycle: {
        startTime: '2026-09-01T00:00:00.000Z',
        endTime: '2026-10-01T00:00:00.000Z',
      },
      items: [
        {
          handle: 'essentials',
          description: 'Essentials',
          price: { __typename: 'FlatRatePrice', active: true, currency: 'USD', amount: '34.99' },
        },
      ],
      legacySubscriptionId: 'gid://shopify/AppSubscription/1',
    });
    const shopifyPricing = {
      isEnabled: vi.fn(() => true),
      activeSubscription,
      planSelectionUrl: vi.fn(() => 'https://admin.shopify.com/example'),
      planHandles: vi.fn(() => ({ ESSENTIALS: 'essentials', PRO: 'pro' })),
    } as unknown as ShopifyAppPricingClient;

    const result = await new BillingService(shopifyPricing).requireActive(storeId);

    expect(activeSubscription).toHaveBeenCalledTimes(1);
    expect(result.accessActive).toBe(true);
  });
});
