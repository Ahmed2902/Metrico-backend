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
import { HIDDEN_BRAIN_TEXT } from '../../../src/modules/business-knowledge/brain-visibility.js';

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

  it('gives a Viewer how many rules and notes there are, but not their text, and everyone else the text', async () => {
    const secret = 'Never spend above 5000 a day';
    const items = [{ id: 'r1', text: secret }];
    mocks.read.mockResolvedValue({ currencyCode: 'EGP', sections: { RULES: { version: 2, value: { items } }, NOTES: { version: 1, value: { items: [{ id: 'n1', text: secret, authorName: 'Ann', createdAt: '2026-12-01' }] } }, BRAND_VOICE: { version: 1, value: { voice: 'Warm' } } } });
    mocks.history.mockResolvedValue({ section: 'RULES', slug: 'rules', versions: [{ version: 2, value: { items } }, { version: 1, value: null }] });
    const viewer = `Bearer ${await issueAccessToken(randomUUID(), [{ storeId: store, role: 'VIEWER' }])}`;
    const read = await request(app).get(base).set('authorization', viewer);
    const history = await request(app).get(`${base}/rules/history`).set('authorization', viewer);
    expect(read.text + history.text).not.toContain('5000');
    expect(read.body.sections.RULES).toEqual({ version: 2, value: { items: [{ id: 'r1', text: HIDDEN_BRAIN_TEXT }] } });
    expect(read.body.sections.NOTES.value.items).toEqual([{ id: 'n1', text: HIDDEN_BRAIN_TEXT, authorName: 'Ann', createdAt: '2026-12-01' }]);
    expect(read.body.sections.BRAND_VOICE.value).toEqual({ voice: 'Warm' });
    expect(history.body.versions).toEqual([{ version: 2, value: { items: [{ id: 'r1', text: HIDDEN_BRAIN_TEXT }] } }, { version: 1, value: null }]);
    for (const role of ['OWNER', 'ADMIN', 'ANALYST'] as const) {
      const auth = `Bearer ${await issueAccessToken(randomUUID(), [{ storeId: store, role }])}`;
      expect((await request(app).get(base).set('authorization', auth)).text, role).toContain(secret);
      expect((await request(app).get(`${base}/rules/history`).set('authorization', auth)).text, role).toContain(secret);
    }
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
