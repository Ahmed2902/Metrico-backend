import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../../src/config/env.js';
import { BillingService } from '../../../src/modules/billing/billing.service.js';
import { ShopifyAppPricingClient } from '../../../src/modules/billing/shopify-app-pricing.client.js';

const subscriptionRepository = vi.hoisted(() => ({
  findUnique: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
}));
const storeRepository = vi.hoisted(() => ({ findUnique: vi.fn() }));

vi.mock('../../../src/lib/prisma.js', () => ({
  prisma: { storeSubscription: subscriptionRepository, store: storeRepository },
}));

const storeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const shopId = 'gid://shopify/Shop/987654321';
const shopDomain = 'staff-review.myshopify.com';
const approvedAt = new Date('2026-11-12T11:24:00Z');
const trialEndsAt = '2026-11-26T11:23:08Z';
const originalEnv = { ...env };

function initialSubscription() {
  return {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    storeId,
    selectedPlan: 'ESSENTIALS',
    status: 'EXPIRED',
    provider: 'SHOPIFY',
    essentialsAdProvider: null,
    trialStartedAt: approvedAt,
    trialEndsAt: approvedAt,
    currentPeriodEndsAt: null,
    canceledAt: null,
    cancelAtEndOfCycle: false,
    shopifyAppSubscriptionId: null,
    shopifyPlanHandle: null,
    lastVerifiedAt: null,
    createdAt: approvedAt,
    updatedAt: approvedAt,
  };
}

function reviewerContract(handle: string, amount: string) {
  return {
    shop: { id: shopId, myshopifyDomain: shopDomain },
    billingPeriod: 'EVERY_30_DAYS',
    cancelAtEndOfCycle: false,
    trialEndsAt,
    currentBillingCycle: null,
    items: [{
      handle,
      description: handle === 'essentials' ? 'Essentials' : 'Pro',
      price: {
        __typename: 'FlatRatePrice',
        active: false, // Retired catalog price does not invalidate the active contract.
        currency: 'USD',
        amount,
      },
    }],
    legacySubscriptionId: null, // Native Shopify App Pricing contracts have no legacy ID.
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(env, {
    SHOPIFY_APP_PRICING_ENABLED: true,
    SHOPIFY_PARTNER_ORG_ID: 'test-org',
    SHOPIFY_PARTNER_API_ACCESS_TOKEN: 'test-only-token',
    SHOPIFY_PARTNER_APP_ID: 'gid://shopify/App/456',
    SHOPIFY_APP_HANDLE: 'metrico',
    SHOPIFY_ESSENTIALS_PLAN_HANDLE: 'essentials',
    SHOPIFY_PRO_PLAN_HANDLE: 'pro',
  });
  let persisted = initialSubscription();
  subscriptionRepository.findUnique.mockImplementation(async () => persisted);
  subscriptionRepository.update.mockImplementation(async ({ data }) => {
    persisted = { ...persisted, ...data };
    return persisted;
  });
  storeRepository.findUnique.mockResolvedValue({
    shopifyShopId: shopId,
    myshopifyDomain: shopDomain,
    shopifyConnection: { status: 'ACTIVE', installedAt: approvedAt },
  });
});
afterEach(() => {
  Object.assign(env, originalEnv);
  vi.unstubAllGlobals();
});

function mockPartnerResponses(...subscriptions: Array<ReturnType<typeof reviewerContract> | null>) {
  const fetchMock = vi.fn();
  for (const subscription of subscriptions) {
    fetchMock.mockResolvedValueOnce(Response.json({
      data: { activeSubscription: subscription },
    }));
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('reviewer-shaped Shopify App Pricing contract, through real response parsing and billing reconciliation', () => {
  it.each([
    ['essentials', '0.0', 'ESSENTIALS'],
    ['pro', '0.00', 'PRO'],
  ] as const)('grants the approved %s no-charge trial without an Admin API check', async (handle, amount, plan) => {
    const fetchMock = mockPartnerResponses(reviewerContract(handle, amount));
    const result = await new BillingService(new ShopifyAppPricingClient()).read(
      storeId, approvedAt, { fresh: true, failOnVerificationError: true },
    );

    expect(result).toMatchObject({
      provider: 'SHOPIFY',
      selectedPlan: plan,
      effectivePlan: plan,
      status: 'ACTIVE',
      accessActive: true,
      trial: { active: true, endsAt: new Date(trialEndsAt) },
      currentPeriodEndsAt: new Date(trialEndsAt),
      shopifyPlanHandle: handle,
      verification: { stale: false },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/graphql.json');
    expect(String(url)).toContain('/api/');
    expect(String(url)).not.toContain('admin.shopify.com');
    const request = JSON.parse(String((init as RequestInit).body)) as {
      query: string;
      variables: { appId: string; shopId: string };
    };
    expect(request.query).toContain('activeSubscription');
    expect(request.variables).toEqual({
      appId: 'gid://shopify/App/456',
      shopId,
    });
    expect(subscriptionRepository.update).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ storeId }),
      data: expect.objectContaining({
        selectedPlan: plan,
        provider: 'SHOPIFY',
        status: 'ACTIVE',
        shopifyAppSubscriptionId: null,
        lastVerifiedAt: approvedAt,
      }),
    }));
  });

  it('does not permanently lock out a reviewer when an initial read precedes Shopify contract visibility', async () => {
    const fetchMock = mockPartnerResponses(null, reviewerContract('essentials', '0.0'));
    const service = new BillingService(new ShopifyAppPricingClient());
    const initiallyMissing = await service.read(storeId, approvedAt, {
      fresh: true, failOnVerificationError: true,
    });
    expect(initiallyMissing).toMatchObject({ accessActive: false, status: 'EXPIRED' });

    const later = await service.read(storeId, new Date(approvedAt.getTime() + 2000), {
      fresh: true, failOnVerificationError: true,
    });
    expect(later).toMatchObject({
      status: 'ACTIVE',
      accessActive: true,
      selectedPlan: 'ESSENTIALS',
      trial: { active: true },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not grant another shop\'s otherwise matching no-charge contract', async () => {
    const contract = reviewerContract('essentials', '0.0');
    contract.shop.id = 'gid://shopify/Shop/other';
    mockPartnerResponses(contract);
    await expect(new BillingService(new ShopifyAppPricingClient()).read(
      storeId, approvedAt, { fresh: true, failOnVerificationError: true },
    )).rejects.toMatchObject({ code: 'SHOPIFY_PLAN_CONFIGURATION_MISMATCH' });
    expect(subscriptionRepository.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'EXPIRED' }),
    }));
  });
});
