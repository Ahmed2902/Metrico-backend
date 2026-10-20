import { beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
const service = vi.hoisted(() => ({
  status: vi.fn(),
  authorize: vi.fn(),
  complete: vi.fn(),
  select: vi.fn(),
  disconnect: vi.fn(),
  sync: vi.fn(),
  settings: vi.fn(),
}));
vi.mock('../../../src/modules/automation/windsor.service.js', () => ({
  windsorMetaService: service,
}));
vi.mock('../../../src/modules/billing/billing.middleware.js', () => ({
  requireActiveSubscription: (_req: Request, _res: Response, next: NextFunction) => next(),
  requireAdProviderEntitlement: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  requireBillingEntitlement: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));
import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';
beforeEach(() => {
  vi.clearAllMocks();
  service.status.mockResolvedValue({ configured: false, connection: null });
  service.authorize.mockResolvedValue({ authorizationUrl: 'https://onboard.windsor.ai/example' });
  service.select.mockResolvedValue({});
});
it('authenticates and scopes Windsor setup to the store owner/admin', async () => {
  const storeId = randomUUID(),
    root = `/v1/stores/${storeId}/automation/windsor-meta`;
  const owner = await issueAccessToken(randomUUID(), [{ storeId, role: 'OWNER' }]);
  const member = await issueAccessToken(randomUUID(), [{ storeId, role: 'MEMBER' }]);
  expect((await request(app).get(root)).status).toBe(401);
  expect(
    (
      await request(app)
        .get(`/v1/stores/${randomUUID()}/automation/windsor-meta`)
        .set('Authorization', `Bearer ${owner}`)
    ).status,
  ).toBe(404);
  expect((await request(app).get(root).set('Authorization', `Bearer ${member}`)).status).toBe(200);
  expect(
    (
      await request(app)
        .post(root + '/authorize')
        .set('Authorization', `Bearer ${member}`)
        .send({})
    ).status,
  ).toBe(403);
  expect(
    (
      await request(app)
        .post(root + '/authorize')
        .set('Authorization', `Bearer ${owner}`)
        .send({})
    ).status,
  ).toBe(200);
  expect(service.authorize).toHaveBeenCalledWith(storeId);
  expect(
    (
      await request(app)
        .post(root + '/account')
        .set('Authorization', `Bearer ${owner}`)
        .send({ accountId: '111', storeId: randomUUID() })
    ).status,
  ).toBe(400);
  expect(
    (
      await request(app)
        .post(root + '/complete')
        .set('Authorization', `Bearer ${owner}`)
        .send({ access_token: 'client-supplied-token' })
    ).status,
  ).toBe(400);
  expect(service.complete).not.toHaveBeenCalled();
  expect(
    (
      await request(app)
        .post(root + '/account')
        .set('Authorization', `Bearer ${owner}`)
        .send({ accountId: 'act_111' })
    ).status,
  ).toBe(200);
  expect(service.select).toHaveBeenCalledWith(storeId, '111');
});
