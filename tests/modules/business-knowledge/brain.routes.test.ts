import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';

const mocks = vi.hoisted(() => ({ requireActive: vi.fn(), read: vi.fn(), update: vi.fn(), history: vi.fn() }));

vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/business-knowledge/brain.service.js', () => ({
  brainService: { read: mocks.read, update: mocks.update, history: mocks.history },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string, role: 'OWNER' | 'ADMIN' | 'MEMBER') => issueAccessToken(randomUUID(), [{ storeId, role }]);
const store = randomUUID();
const base = `/v1/stores/${store}/business-brain`;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  mocks.read.mockResolvedValue({ sections: {} });
  mocks.update.mockResolvedValue({ version: 1 });
  mocks.history.mockResolvedValue({ versions: [] });
});

describe('Business Brain routes (AHM-174)', () => {
  it('needs a session and hides other stores', async () => {
    expect((await request(app).get(base)).status).toBe(401);
    expect((await request(app).put(`${base}/goals`).send({ value: {} })).status).toBe(401);
    const other = await request(app).get(`/v1/stores/${randomUUID()}/business-brain`).set('authorization', `Bearer ${await token(store, 'OWNER')}`);
    expect(other.status).toBe(404);
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('lets a member read but not write', async () => {
    const auth = `Bearer ${await token(store, 'MEMBER')}`;
    expect((await request(app).get(base).set('authorization', auth)).status).toBe(200);
    expect((await request(app).get(`${base}/goals/history?limit=5`).set('authorization', auth)).status).toBe(200);
    expect(mocks.history).toHaveBeenCalledWith(store, 'GOALS', 5);
    const write = await request(app).put(`${base}/goals`).set('authorization', auth).send({ value: { targetRoas: 3 } });
    expect(write.status).toBe(403);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('lets an owner or admin write, with the actor and expected version passed on', async () => {
    for (const role of ['OWNER', 'ADMIN'] as const) {
      const res = await request(app).put(`${base}/ad-policy`).set('authorization', `Bearer ${await token(store, role)}`).send({ value: { approvedClaims: [], bannedWords: ['free'] }, expectedVersion: 2 });
      expect(res.status).toBe(200);
    }
    expect(mocks.update).toHaveBeenCalledWith(store, expect.any(String), 'AD_POLICY', { approvedClaims: [], bannedWords: ['free'] }, 2);
  });

  it('rejects an unknown section and a bad body', async () => {
    const auth = `Bearer ${await token(store, 'OWNER')}`;
    expect((await request(app).put(`${base}/nope`).set('authorization', auth).send({ value: {} })).status).toBe(400);
    expect((await request(app).get(`${base}/nope/history`).set('authorization', auth)).status).toBe(400);
    expect((await request(app).put(`${base}/goals`).set('authorization', auth).send({ value: {}, expectedVersion: -1 })).status).toBe(400);
    expect((await request(app).get(`${base}/goals/history?limit=0`).set('authorization', auth)).status).toBe(400);
  });
});
