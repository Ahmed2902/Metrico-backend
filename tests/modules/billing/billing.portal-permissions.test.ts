import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreRoleClaim } from '../../../src/types/auth.js';
import { billingService } from '../../../src/modules/billing/billing.service.js';
import { billingRouter } from '../../../src/modules/billing/billing.routes.js';
import { errorHandler } from '../../../src/middleware/error-handler.js';

const storeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const pricingPage = 'https://admin.shopify.com/store/reviewer/charges/metrico/pricing_plans';

// Exercise real store-membership and role gates, but simulate an authenticated Shopify ID token.
// A missing session must still be rejected before a member can access the pricing URL.
vi.mock('../../../src/middleware/auth.middleware.js', () => ({
  requireAuth: (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.header('x-test-session') !== 'valid') {
      res.status(401).json({ code: 'UNAUTHORIZED' });
      return;
    }
    next();
  },
}));

function app(role: StoreRoleClaim = 'ANALYST', hasMembership = true) {
  const server = express();
  server.use(express.json());
  server.use('/stores/:storeId/billing', (req, _res, next) => {
    req.context = {
      userId: 'authenticated-shopify-user',
      storeAccess: hasMembership ? [{ storeId, role }] : [],
    };
    next();
  }, billingRouter);
  server.use(errorHandler);
  return server;
}

afterEach(() => vi.restoreAllMocks());

describe('Shopify plan selection permissions', () => {
  for (const role of ['OWNER', 'ADMIN', 'ANALYST'] as const) {
    it(`allows an authenticated ${role} to open the hosted pricing page`, async () => {
      const portal = vi.spyOn(billingService, 'portal').mockResolvedValue({
        mode: 'SHOPIFY_APP_PRICING',
        url: pricingPage,
        message: 'Shopify approves charges',
      });
      const response = await request(app(role))
        .get(`/stores/${storeId}/billing/portal`)
        .set('x-test-session', 'valid');

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        mode: 'SHOPIFY_APP_PRICING',
        url: pricingPage,
      });
      expect(portal).toHaveBeenCalledOnce();
      expect(portal).toHaveBeenCalledWith(storeId);
    });
  }

  it('still requires an authenticated Shopify session', async () => {
    const portal = vi.spyOn(billingService, 'portal');
    const response = await request(app())
      .get(`/stores/${storeId}/billing/portal`);
    expect(response.status).toBe(401);
    expect(portal).not.toHaveBeenCalled();
  });

  it('does not leak a pricing URL to users who do not belong to the store', async () => {
    const portal = vi.spyOn(billingService, 'portal');
    const response = await request(app('ANALYST', false))
      .get(`/stores/${storeId}/billing/portal`)
      .set('x-test-session', 'valid');

    expect(response.status).toBe(404);
    expect(portal).not.toHaveBeenCalled();
  });

  it('does not grant ANALYST access to subscription writes or forced refresh', async () => {
    const refresh = vi.spyOn(billingService, 'refreshFromShopify');
    const selectPlan = vi.spyOn(billingService, 'selectPlan');
    const selectProvider = vi.spyOn(billingService, 'selectEssentialsAdProvider');

    const client = request(app('ANALYST'));
    const responses = await Promise.all([
      client.post(`/stores/${storeId}/billing/refresh`).set('x-test-session', 'valid'),
      client.patch(`/stores/${storeId}/billing/plan`).set('x-test-session', 'valid').send({ plan: 'PRO' }),
      client.patch(`/stores/${storeId}/billing/ad-provider`).set('x-test-session', 'valid').send({ provider: 'TIKTOK' }),
    ]);
    for (const response of responses) {
      expect(response.status).toBe(403);
      expect(response.body.error?.code).toBe('FORBIDDEN');
    }
    expect(refresh).not.toHaveBeenCalled();
    expect(selectPlan).not.toHaveBeenCalled();
    expect(selectProvider).not.toHaveBeenCalled();
  });
});
