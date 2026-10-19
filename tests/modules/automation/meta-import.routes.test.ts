import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const service = vi.hoisted(() => ({
  status: vi.fn(),
  rotate: vi.fn(),
  revoke: vi.fn(),
  clearReports: vi.fn(),
  receive: vi.fn(),
}));
vi.mock('../../../src/modules/automation/meta-import.service.js', () => ({
  metaImportService: service,
}));
vi.mock('../../../src/modules/billing/billing.middleware.js', () => ({
  requireActiveSubscription: (_req: Request, _res: Response, next: NextFunction) => next(),
  requireBillingEntitlement: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  requireAdProviderEntitlement: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));
import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';
beforeEach(() => {
  vi.clearAllMocks();
  service.status.mockResolvedValue({ enabled: false, rows: [] });
  service.receive.mockResolvedValue({ ok: true, savedRows: 0 });
  service.rotate.mockResolvedValue({ token: 'new-key' });
});
describe('automation receiver boundaries', () => {
  it('requires membership for status and owner/admin for key management', async () => {
    const store = randomUUID(),
      user = randomUUID();
    const owner = await issueAccessToken(user, [{ storeId: store, role: 'OWNER' }]);
    const member = await issueAccessToken(user, [{ storeId: store, role: 'MEMBER' }]);
    const root = `/v1/stores/${store}/automation/meta-insights`;
    expect((await request(app).get(root)).status).toBe(401);
    expect(
      (
        await request(app)
          .get(`/v1/stores/${randomUUID()}/automation/meta-insights`)
          .set('Authorization', `Bearer ${owner}`)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post(root + '/key')
          .set('Authorization', `Bearer ${member}`)
          .send({})
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .delete(root + '/reports')
          .set('Authorization', `Bearer ${member}`)
      ).status,
    ).toBe(403);
    const result = await request(app)
      .post(root + '/key')
      .set('Authorization', `Bearer ${owner}`)
      .send({});
    expect(result.status).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(service.rotate).toHaveBeenCalledExactlyOnceWith(store);
  });
  it('accepts only a header key and an empty check body, never a supplied tenant', async () => {
    const endpoint = '/v1/automation/meta-insights/check';
    expect((await request(app).post(endpoint).send({})).status).toBe(401);
    expect(
      (
        await request(app)
          .post(endpoint + '?token=secret')
          .send({})
      ).status,
    ).toBe(401);
    expect(
      (
        await request(app)
          .post(endpoint)
          .set('Authorization', 'Bearer scoped-key')
          .send({ storeId: randomUUID() })
      ).status,
    ).toBe(400);
    const result = await request(app)
      .post(endpoint)
      .set('Authorization', 'Bearer scoped-key')
      .send({});
    expect(result.status).toBe(200);
    expect(service.receive).toHaveBeenCalledExactlyOnceWith('scoped-key');
  });
  it('rejects unknown/campaign/detailed payloads before storing any data', async () => {
    const result = await request(app)
      .post('/v1/automation/meta-insights/daily')
      .set('Authorization', 'Bearer scoped-key')
      .send({ version: 1, level: 'ad', access_token: 'no' });
    expect(result.status).toBe(400);
    expect(service.receive).not.toHaveBeenCalled();
  });
});
