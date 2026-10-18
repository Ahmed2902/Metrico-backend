import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const service = vi.hoisted(() => ({
  read: vi.fn(),
  findings: vi.fn(),
  briefs: vi.fn(),
  updateFinding: vi.fn(),
}));
vi.mock('../../../src/modules/commerce/commerce.service.js', () => ({ commerceService: service }));
vi.mock('../../../src/modules/billing/billing.middleware.js', () => ({
  requireActiveSubscription: (_req: Request, _res: Response, next: NextFunction) => next(),
  requireBillingEntitlement: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  requireAdProviderEntitlement: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));
import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';
beforeEach(() => {
  vi.clearAllMocks();
  service.findings.mockResolvedValue({ findings: [], readiness: { complete: true } });
  service.briefs.mockResolvedValue({ items: [] });
});
describe('Shopify-only commerce API boundaries', () => {
  it('requires authentication and hides other stores before reading facts', async () => {
    const store = randomUUID();
    expect((await request(app).get(`/v1/stores/${store}/commerce/snapshot`)).status).toBe(401);
    const token = await issueAccessToken(randomUUID(), [{ storeId: randomUUID(), role: 'OWNER' }]);
    expect(
      (
        await request(app)
          .get(`/v1/stores/${store}/commerce/snapshot`)
          .set('authorization', `Bearer ${token}`)
      ).status,
    ).toBe(404);
    expect(service.findings).not.toHaveBeenCalled();
  });
  it('binds the period and response to the authenticated member store', async () => {
    const store = randomUUID();
    const token = await issueAccessToken(randomUUID(), [{ storeId: store, role: 'MEMBER' }]);
    const res = await request(app)
      .get(`/v1/stores/${store}/commerce/snapshot?days=28`)
      .set('authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(service.findings).toHaveBeenCalledWith(store, 28);
    expect(
      (
        await request(app)
          .get(`/v1/stores/${store}/commerce/snapshot?days=365`)
          .set('authorization', `Bearer ${token}`)
      ).status,
    ).toBe(400);
  });
  it('validates finding lifecycle payloads and cannot accept another tenant in the body', async () => {
    const store = randomUUID();
    const token = await issueAccessToken(randomUUID(), [{ storeId: store, role: 'OWNER' }]);
    const endpoint = `/v1/stores/${store}/commerce/findings`;
    expect(
      (
        await request(app)
          .patch(endpoint)
          .set('authorization', `Bearer ${token}`)
          .send({ key: 'sales:a', state: 'DELETE' })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .patch(endpoint)
          .set('authorization', `Bearer ${token}`)
          .send({ key: 'sales:a', state: 'REVIEWED', storeId: randomUUID() })
      ).status,
    ).toBe(400);
    expect(service.updateFinding).not.toHaveBeenCalled();
    expect(
      (
        await request(app)
          .patch(endpoint)
          .set('authorization', `Bearer ${token}`)
          .send({ key: 'sales:a', state: 'REVIEWED' })
      ).status,
    ).toBe(200);
    expect(service.updateFinding).toHaveBeenCalledWith(store, 'sales:a', 'REVIEWED');
  });
  it('retires provider, conversion and advertising analytical endpoints', async () => {
    const store = randomUUID();
    const token = await issueAccessToken(randomUUID(), [{ storeId: store, role: 'OWNER' }]);
    for (const route of [
      'integrations/meta/status',
      'integrations/tiktok/status',
      'integrations/google-ads/status',
      'conversion-delivery/status',
      'analytics/advertising/unified',
      'analytics/product-ads',
      'analytics/campaigns',
    ]) {
      const result = await request(app)
        .get(`/v1/stores/${store}/${route}`)
        .set('authorization', `Bearer ${token}`);
      expect(result.status, route).toBe(404);
    }
  });
});
