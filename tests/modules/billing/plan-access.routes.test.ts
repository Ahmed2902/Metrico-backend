import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STRIDE_PLAN_CATALOG } from '../../../src/modules/billing/billing.catalog.js';
import { billingService } from '../../../src/modules/billing/billing.service.js';

const cachedProPayload = {
  overview: {
    commerce: { current: { netOrderValue: 250, orders: 2 } },
    advertising: [{ spend: 100 }],
    blended: { current: { mer: 2.5 } },
    profitability: {
      current: { contributionBeforeAds: 150, adSpend: 100, contributionAfterAds: 50 },
    },
  },
  sections: {
    intelligence: {
      available: true,
      data: { recommendations: [{ entityId: 'private-campaign' }] },
    },
  },
};
vi.mock('../../../src/middleware/auth.middleware.js', () => ({
  requireAuth: (_q: unknown, _s: unknown, next: () => void) => next(),
}));
vi.mock('../../../src/middleware/store.middleware.js', () => ({
  requireCapability: () => (_q: unknown, _s: unknown, next: () => void) => next(),
  requireStoreMembership: (q: { context: unknown }, _s: unknown, next: () => void) => {
    q.context = { storeId: 'store' };
    next();
  },
}));
vi.mock('../../../src/modules/demo/demo.middleware.js', () => ({
  demoDataMiddleware: (_q: unknown, _s: unknown, next: () => void) => next(),
}));
vi.mock('../../../src/modules/analytics/core/product-ads-analytics.controller.js', () => ({
  unifiedAnalyticsController: new Proxy(
    {},
    { get: () => (_q: unknown, s: express.Response) => s.json({ campaign: 'Pro campaign' }) },
  ),
}));
vi.mock('../../../src/modules/analytics/dashboard/dashboard.controller.js', () => ({
  dashboardController: { read: (_q: unknown, s: express.Response) => s.json(cachedProPayload) },
}));
import { analyticsRouter } from '../../../src/modules/analytics/analytics.routes.js';

function app(plan: 'ESSENTIALS' | 'PRO') {
  vi.spyOn(billingService, 'requireActive').mockResolvedValue({
    accessActive: true,
    effectivePlan: plan,
    entitlements: STRIDE_PLAN_CATALOG[plan],
  } as never);
  vi.spyOn(billingService, 'portal').mockResolvedValue({
    mode: 'SHOPIFY_APP_PRICING',
    url: 'https://admin.shopify.com/store/test/charges/metrico/pricing_plans',
    message: '',
  });
  const app = express();
  app.use('/analytics', analyticsRouter);
  app.use(
    (
      error: { statusCode: number; code: string },
      _q: express.Request,
      s: express.Response,
      _next: express.NextFunction,
    ) => s.status(error.statusCode ?? 500).json({ code: error.code }),
  );
  return app;
}
afterEach(() => vi.restoreAllMocks());
describe('advertising plan boundaries', () => {
  for (const path of [
    '/advertising/unified/campaigns',
    '/product-ads/unified',
    '/campaigns',
    '/ads/example',
    '/unified/home',
    '/unified/decisions',
  ]) {
    for (const mode of ['live', 'demo']) {
      it(`blocks an Essentials direct request to ${path} in ${mode}`, async () => {
        const response = await request(app('ESSENTIALS'))
          .get(`/analytics${path}`)
          .set('X-Metrico-Data-Mode', mode);
        expect(response.status).toBe(403);
        expect(response.body.code).toBe('PLAN_UPGRADE_REQUIRED');
        expect(response.body).not.toHaveProperty('campaign');
      });
    }
  }
  it('allows Pro campaign analytics', async () => {
    const response = await request(app('PRO')).get('/analytics/advertising/unified/campaigns');
    expect(response.status).toBe(200);
    expect(response.body.campaign).toBe('Pro campaign');
  });
  it('keeps commerce available after downgrade while removing cached Pro advertising data', async () => {
    const response = await request(app('ESSENTIALS')).get('/analytics/dashboard');
    expect(response.status).toBe(200);
    expect(response.body.overview.commerce.current).toEqual({ netOrderValue: 250, orders: 2 });
    expect(response.body.overview.advertising).toEqual([]);
    expect(response.body.overview.blended).toBeNull();
    expect(response.body.overview.profitability.current).toEqual({
      contributionBeforeAds: 150,
      adSpend: null,
      contributionAfterAds: null,
    });
    expect(response.body.sections.intelligence.data).toBeNull();
    expect(cachedProPayload.overview.advertising[0]!.spend).toBe(100);
  });
  it('leaves Pro cached summaries intact', async () => {
    const response = await request(app('PRO')).get('/analytics/dashboard');
    expect(response.body).toEqual(cachedProPayload);
  });
});
