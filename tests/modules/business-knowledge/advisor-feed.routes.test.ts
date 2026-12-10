import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';

const mocks = vi.hoisted(() => ({ requireActive: vi.fn(), feed: vi.fn(), top: vi.fn(), detail: vi.fn(), changeStatus: vi.fn(), dismiss: vi.fn() }));

vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/business-knowledge/advisor-feed.service.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  advisorFeedService: { feed: mocks.feed, top: mocks.top, detail: mocks.detail, changeStatus: mocks.changeStatus, dismissCourierPrompt: mocks.dismiss },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string, role: 'OWNER' | 'ADMIN' | 'MEMBER') => issueAccessToken(randomUUID(), [{ storeId, role }]);
const store = randomUUID();
const base = `/v1/stores/${store}/findings`;
const id = `fnd_${'a'.repeat(32)}`;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  mocks.feed.mockResolvedValue({ items: [] });
  mocks.top.mockResolvedValue({ items: [] });
  mocks.detail.mockResolvedValue({ id });
  mocks.changeStatus.mockResolvedValue({ id });
  mocks.dismiss.mockResolvedValue({ dismissed: true });
});

describe('Advisor feed routes (AHM-176)', () => {
  it('needs a session and hides other stores', async () => {
    expect((await request(app).get(base)).status).toBe(401);
    expect((await request(app).post(`${base}/${id}/status`).send({ status: 'SEEN' })).status).toBe(401);
    const other = await request(app).get(`/v1/stores/${randomUUID()}/findings`).set('authorization', `Bearer ${await token(store, 'OWNER')}`);
    expect(other.status).toBe(404);
    expect(mocks.feed).not.toHaveBeenCalled();
  });

  it('reads the feed with defaults and filters', async () => {
    const auth = `Bearer ${await token(store, 'MEMBER')}`;
    expect((await request(app).get(base).set('authorization', auth)).status).toBe(200);
    expect(mocks.feed).toHaveBeenLastCalledWith(store, { status: 'OPEN', page: 1, pageSize: 20 }, true);
    await request(app).get(`${base}?area=MONEY&status=SNOOZED&page=2&pageSize=5`).set('authorization', auth);
    expect(mocks.feed).toHaveBeenLastCalledWith(store, { area: 'MONEY', status: 'SNOOZED', page: 2, pageSize: 5 }, true);
    expect((await request(app).get(`${base}?area=NOPE`).set('authorization', auth)).status).toBe(400);
    expect((await request(app).get(`${base}?status=RESOLVEDISH`).set('authorization', auth)).status).toBe(400);
    expect((await request(app).get(`${base}?pageSize=500`).set('authorization', auth)).status).toBe(400);
  });

  it('serves the top recommendations before the finding-id route, with a limit of 1 to 10', async () => {
    const auth = `Bearer ${await token(store, 'MEMBER')}`;
    expect((await request(app).get(`${base}/top`).set('authorization', auth)).status).toBe(200);
    expect(mocks.top).toHaveBeenLastCalledWith(store, { limit: 5 }, true);
    expect(mocks.detail).not.toHaveBeenCalled();
    await request(app).get(`${base}/top?limit=10`).set('authorization', auth);
    expect(mocks.top).toHaveBeenLastCalledWith(store, { limit: 10 }, true);
    expect((await request(app).get(`${base}/top?limit=11`).set('authorization', auth)).status).toBe(400);
    expect((await request(app).get(`${base}/top?limit=0`).set('authorization', auth)).status).toBe(400);
    expect((await request(app).get(`${base}/top`)).status).toBe(401);
  });

  it('serves the evidence for one finding and rejects a malformed id', async () => {
    const auth = `Bearer ${await token(store, 'MEMBER')}`;
    expect((await request(app).get(`${base}/${id}`).set('authorization', auth)).status).toBe(200);
    expect(mocks.detail).toHaveBeenCalledWith(store, id, true);
    expect((await request(app).get(`${base}/not-an-id`).set('authorization', auth)).status).toBe(400);
  });

  it('lets any member change a status, passing the actor, and validates the body', async () => {
    for (const role of ['MEMBER', 'ADMIN', 'OWNER'] as const) {
      const res = await request(app).post(`${base}/${id}/status`).set('authorization', `Bearer ${await token(store, role)}`).send({ status: 'DISMISSED', reason: 'NOT_RELEVANT' });
      expect(res.status).toBe(200);
    }
    expect(mocks.changeStatus).toHaveBeenCalledWith(store, id, { status: 'DISMISSED', reason: 'NOT_RELEVANT' }, expect.any(String), true);
    const auth = `Bearer ${await token(store, 'MEMBER')}`;
    expect((await request(app).post(`${base}/${id}/status`).set('authorization', auth).send({ status: 'DISMISSED' })).status).toBe(400);
    expect((await request(app).post(`${base}/${id}/status`).set('authorization', auth).send({ status: 'RESOLVED' })).status).toBe(400);
    expect((await request(app).post(`${base}/${id}/status`).set('authorization', auth).send({ status: 'SNOOZED' })).status).toBe(400);
  });

  it('lets only an owner or admin close the courier prompt', async () => {
    expect((await request(app).post(`${base}/courier-prompt/dismiss`).set('authorization', `Bearer ${await token(store, 'MEMBER')}`)).status).toBe(403);
    expect(mocks.dismiss).not.toHaveBeenCalled();
    for (const role of ['OWNER', 'ADMIN'] as const) {
      expect((await request(app).post(`${base}/courier-prompt/dismiss`).set('authorization', `Bearer ${await token(store, role)}`)).status).toBe(200);
    }
    expect(mocks.dismiss).toHaveBeenCalledTimes(2);
  });
});
