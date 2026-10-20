import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
const service = vi.hoisted(() => ({
  status: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
  clearReports: vi.fn(),
  provision: vi.fn(),
  verify: vi.fn(),
  settings: vi.fn(),
  sync: vi.fn(),
}));
const capi = vi.hoisted(() => ({ testMakeCapi: vi.fn() }));
const reads = vi.hoisted(() => ({
  insights: vi.fn().mockResolvedValue({ items: [] }),
  deliveries: vi.fn().mockResolvedValue({ items: [] }),
}));
vi.mock('../../../src/modules/automation/make.read.js', async (original) => ({
  ...(await original()),
  makeMetaReadService: reads,
}));
vi.mock('../../../src/modules/automation/make.service.js', async (original) => ({
  ...(await original()),
  makeMetaService: service,
}));
vi.mock('../../../src/modules/automation/make.capi.js', () => capi);
vi.mock('../../../src/modules/billing/billing.middleware.js', () => ({
  requireActiveSubscription: (_req: Request, _res: Response, next: NextFunction) => next(),
  requireAdProviderEntitlement: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  requireBillingEntitlement: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));
import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';
beforeEach(() => {
  vi.clearAllMocks();
  service.status.mockResolvedValue({ connection: null });
  service.connect.mockResolvedValue({ connection: { connected: true } });
  service.disconnect.mockResolvedValue({ connected: false });
});
describe('Make merchant API boundaries', () => {
  it('allows members to read active Meta insights and delivery history for their own store', async () => {
    const store = randomUUID(),
      member = await issueAccessToken(randomUUID(), [{ storeId: store, role: 'MEMBER' }]);
    const root = `/v1/stores/${store}/automation/make-meta`;
    expect(
      (
        await request(app)
          .get(root + '/insights?level=adset&days=28')
          .set('Authorization', `Bearer ${member}`)
      ).status,
    ).toBe(200);
    expect(reads.insights).toHaveBeenCalledWith(
      store,
      expect.objectContaining({ level: 'adset', days: 28 }),
    );
    expect(
      (
        await request(app)
          .get(root + '/deliveries')
          .set('Authorization', `Bearer ${member}`)
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .get(root + '/insights?storeId=another-store')
          .set('Authorization', `Bearer ${member}`)
      ).status,
    ).toBe(400);
  });
  it('requires membership to read and owner/admin to manage, using only the authenticated store', async () => {
    const store = randomUUID(),
      user = randomUUID(),
      root = `/v1/stores/${store}/automation/make-meta`;
    const owner = await issueAccessToken(user, [{ storeId: store, role: 'OWNER' }]);
    const member = await issueAccessToken(user, [{ storeId: store, role: 'MEMBER' }]);
    expect((await request(app).get(root)).status).toBe(401);
    expect(
      (
        await request(app)
          .get(`/v1/stores/${randomUUID()}/automation/make-meta`)
          .set('Authorization', `Bearer ${owner}`)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post(root + '/connect')
          .set('Authorization', `Bearer ${member}`)
          .send({})
      ).status,
    ).toBe(403);
    expect((await request(app).delete(root).set('Authorization', `Bearer ${member}`)).status).toBe(
      403,
    );
    const response = await request(app).get(root).set('Authorization', `Bearer ${member}`);
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(service.status).toHaveBeenCalledExactlyOnceWith(store);
    const body = { zone: 'eu2', teamId: 111, apiToken: 'merchant-owned-private-token' };
    expect(
      (
        await request(app)
          .post(root + '/connect')
          .set('Authorization', `Bearer ${owner}`)
          .send(body)
      ).status,
    ).toBe(200);
    expect(service.connect).toHaveBeenCalledExactlyOnceWith(store, body);
  });
  it('rejects tenant spoofing, arbitrary outbound URLs and report runs with unexpected fields', async () => {
    const store = randomUUID(),
      owner = await issueAccessToken(randomUUID(), [{ storeId: store, role: 'OWNER' }]),
      root = `/v1/stores/${store}/automation/make-meta`;
    for (const body of [
      { zone: 'https://evil.test', teamId: 1, apiToken: 'private-token-long-enough' },
      { zone: 'eu1', teamId: 1, apiToken: 'private-token-long-enough', storeId: randomUUID() },
    ])
      expect(
        (
          await request(app)
            .post(root + '/connect')
            .set('Authorization', `Bearer ${owner}`)
            .send(body)
        ).status,
      ).toBe(400);
    expect(service.connect).not.toHaveBeenCalled();
    expect(
      (
        await request(app)
          .post(root + '/sync')
          .set('Authorization', `Bearer ${owner}`)
          .send({ accountId: 'fixed-other-account' })
      ).status,
    ).toBe(400);
    expect(service.sync).not.toHaveBeenCalled();
    expect(
      (
        await request(app)
          .post(root + '/test-capi')
          .set('Authorization', `Bearer ${owner}`)
          .send({ testEventCode: 'TEST123', user_data: { em: 'customer@example.test' } })
      ).status,
    ).toBe(400);
    expect(capi.testMakeCapi).not.toHaveBeenCalled();
  });
});
