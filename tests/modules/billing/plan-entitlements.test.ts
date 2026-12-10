import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STRIDE_PLAN_CATALOG, V1_TRIAL_DAYS } from '../../../src/modules/billing/billing.catalog.js';
import { requireBillingEntitlement } from '../../../src/modules/billing/billing.middleware.js';
import { BillingService, billingService, type V1Entitlement } from '../../../src/modules/billing/billing.service.js';

type Plan = keyof typeof STRIDE_PLAN_CATALOG;
const plans: Plan[] = ['ESSENTIALS', 'PRO'];

function serviceFor(plan: Plan, entitlements: Record<string, unknown> = STRIDE_PLAN_CATALOG[plan]) {
  const service = new BillingService(
    { isEnabled: () => false } as never,
    {} as never,
    { recordQuietly: vi.fn() } as never,
  );
  vi.spyOn(service, 'requireActive').mockResolvedValue({
    accessActive: true,
    effectivePlan: plan,
    essentialsAdProvider: null,
    entitlements,
  } as never);
  vi.spyOn(service, 'portal').mockResolvedValue({
    mode: 'SHOPIFY_APP_PRICING',
    url: 'https://admin.shopify.com/store/test/charges/metrico/pricing_plans',
    message: '',
  });
  return service;
}

afterEach(() => vi.restoreAllMocks());

describe('plan catalog', () => {
  it('prices the two Shopify plans', () => {
    expect(STRIDE_PLAN_CATALOG.ESSENTIALS.monthlyUsd).toBe(34.99);
    expect(STRIDE_PLAN_CATALOG.PRO.monthlyUsd).toBe(49.99);
    expect(V1_TRIAL_DAYS).toBe(14);
  });

  it('sets each plan’s limits', () => {
    expect(STRIDE_PLAN_CATALOG.ESSENTIALS).toMatchObject({ maxSeats: 3, recommendationLimit: 10, maxAdChannels: null });
    expect(STRIDE_PLAN_CATALOG.PRO).toMatchObject({ maxSeats: 10, recommendationLimit: 50, maxAdChannels: null });
  });

  it('gives Essentials the whole decision engine on every channel', () => {
    expect(STRIDE_PLAN_CATALOG.ESSENTIALS).toMatchObject({
      sessionExplorer: true,
      storefrontFunnels: true,
      inventoryIntelligence: true,
      commerceIntelligence: true,
      weeklyBriefs: true,
      readOnlyMcp: true,
      visitorJourneys: true,
      advancedAttribution: true,
      serverSideConversions: 'ALL_CONFIGURED_PROVIDERS',
    });
  });

  it('keeps ad-level and cross-channel findings for Pro', () => {
    expect(STRIDE_PLAN_CATALOG.ESSENTIALS).toMatchObject({ productAds: false, crossChannelIntelligence: false });
    expect(STRIDE_PLAN_CATALOG.PRO).toMatchObject({ productAds: true, crossChannelIntelligence: true });
  });
});

describe('entitlement checks per plan', () => {
  const matrix: Array<[V1Entitlement, Record<Plan, boolean>]> = [
    ['READ_ONLY_MCP', { ESSENTIALS: true, PRO: true }],
    ['VISITOR_JOURNEYS', { ESSENTIALS: true, PRO: true }],
    ['ADVANCED_ATTRIBUTION', { ESSENTIALS: true, PRO: true }],
    ['MULTI_AD_CHANNEL', { ESSENTIALS: true, PRO: true }],
    ['PRODUCT_ADS', { ESSENTIALS: false, PRO: true }],
    ['CROSS_CHANNEL_INTELLIGENCE', { ESSENTIALS: false, PRO: true }],
  ];

  for (const [entitlement, expected] of matrix) {
    for (const plan of plans) {
      it(`${expected[plan] ? 'allows' : 'blocks'} ${entitlement} on ${plan}`, async () => {
        const service = serviceFor(plan);
        if (expected[plan]) {
          await expect(service.requireEntitlement('store', entitlement)).resolves.toMatchObject({ effectivePlan: plan });
        } else {
          await expect(service.requireEntitlement('store', entitlement)).rejects.toMatchObject({
            statusCode: 403,
            code: 'PLAN_UPGRADE_REQUIRED',
            details: expect.objectContaining({ entitlement, currentPlan: plan, requiredPlan: 'PRO' }),
          });
        }
      });
    }
  }
});

describe('ad channels', () => {
  for (const plan of plans) {
    it(`lets ${plan} use any connected channel without choosing one`, async () => {
      const service = serviceFor(plan);
      for (const provider of ['META', 'TIKTOK', 'GOOGLE_ADS'] as const) {
        await expect(service.requireAdProvider('store', provider)).resolves.toBeDefined();
        await expect(service.requireAdProviderReadOnly('store', provider)).resolves.toBeDefined();
      }
    });

    it(`tells ${plan} that no channel selection is needed`, async () => {
      await expect(serviceFor(plan).selectEssentialsAdProvider('store', 'META')).rejects.toMatchObject({
        statusCode: 409,
        code: 'PLAN_CHANNEL_SELECTION_NOT_REQUIRED',
      });
    });
  }
});

describe('read-only MCP route', () => {
  function app() {
    const app = express();
    app.get('/mcp', (req, _res, next) => {
      req.context = { storeId: 'store' } as never;
      next();
    }, requireBillingEntitlement('READ_ONLY_MCP'), (_req, res) => res.json({ ok: true }));
    app.use(
      (error: { statusCode?: number; code?: string }, _q: express.Request, s: express.Response, _n: express.NextFunction) =>
        s.status(error.statusCode ?? 500).json({ code: error.code }),
    );
    return app;
  }

  for (const plan of plans) {
    it(`serves MCP to ${plan}`, async () => {
      vi.spyOn(billingService, 'requireEntitlement').mockImplementation((storeId, entitlement) =>
        serviceFor(plan).requireEntitlement(storeId, entitlement),
      );
      const response = await request(app()).get('/mcp');
      expect(response.status).toBe(200);
    });
  }

  it('still refuses a plan without the MCP entitlement', async () => {
    const withoutMcp = { ...STRIDE_PLAN_CATALOG.ESSENTIALS, readOnlyMcp: false };
    vi.spyOn(billingService, 'requireEntitlement').mockImplementation((storeId, entitlement) =>
      serviceFor('ESSENTIALS', withoutMcp).requireEntitlement(storeId, entitlement),
    );
    const response = await request(app()).get('/mcp');
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('PLAN_UPGRADE_REQUIRED');
  });
});
