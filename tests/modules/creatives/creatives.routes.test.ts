import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';
import type * as CreativesServiceModule from '../../../src/modules/creatives/creatives.service.js';

const mocks = vi.hoisted(() => ({ requireActive: vi.fn(), top: vi.fn(), analysis: vi.fn(), detail: vi.fn(), reads: vi.fn() }));

vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/creatives/creatives.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof CreativesServiceModule>()),
  creativesService: { topCreatives: mocks.top, analysis: mocks.analysis, analysisDetail: mocks.detail, creativeReads: mocks.reads },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string) => issueAccessToken(randomUUID(), [{ storeId, role: 'MEMBER' }]);
const store = randomUUID();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  mocks.top.mockResolvedValue({ items: [] });
  mocks.analysis.mockResolvedValue({ items: [] });
  mocks.detail.mockResolvedValue({ item: {} });
  mocks.reads.mockResolvedValue({ items: [] });
});

describe('Top creatives route (AHM-190)', () => {
  it('needs a session and a store membership', async () => {
    expect((await request(app).get(`/v1/stores/${store}/creatives/top`)).status).toBe(401);
    expect((await request(app).get(`/v1/stores/${randomUUID()}/creatives/top`).set('authorization', `Bearer ${await token(store)}`)).status).toBe(404);
    expect(mocks.top).not.toHaveBeenCalled();
  });

  it('reads the last completed week by default, with a limit of 10', async () => {
    const res = await request(app).get(`/v1/stores/${store}/creatives/top`).set('authorization', `Bearer ${await token(store)}`);
    expect(res.status).toBe(200);
    expect(mocks.top).toHaveBeenCalledWith(store, { weeksAgo: 0, limit: 10 });
  });

  it('passes the week, provider and limit through, and rejects bad input', async () => {
    const auth = `Bearer ${await token(store)}`;
    expect((await request(app).get(`/v1/stores/${store}/creatives/top?weeksAgo=2&provider=TIKTOK&limit=5`).set('authorization', auth)).status).toBe(200);
    expect(mocks.top).toHaveBeenCalledWith(store, { weeksAgo: 2, provider: 'TIKTOK', limit: 5 });
    for (const q of ['provider=SNAPCHAT', 'limit=0', 'limit=26', 'weeksAgo=-1', 'weeksAgo=13']) {
      expect((await request(app).get(`/v1/stores/${store}/creatives/top?${q}`).set('authorization', auth)).status).toBe(400);
    }
  });
});

describe('Creative analysis routes (AHM-242)', () => {
  it('needs a session, and reads with the defaults', async () => {
    expect((await request(app).get(`/v1/stores/${store}/creatives/analysis`)).status).toBe(401);
    const res = await request(app).get(`/v1/stores/${store}/creatives/analysis`).set('authorization', `Bearer ${await token(store)}`);
    expect(res.status).toBe(200);
    expect(mocks.analysis).toHaveBeenCalledWith(store, { days: 14, limit: 25 });
  });

  it('passes filters through and rejects bad input', async () => {
    const auth = `Bearer ${await token(store)}`;
    expect((await request(app).get(`/v1/stores/${store}/creatives/analysis?days=7&provider=META&mediaType=VIDEO&limit=5`).set('authorization', auth)).status).toBe(200);
    expect(mocks.analysis).toHaveBeenCalledWith(store, { days: 7, provider: 'META', mediaType: 'VIDEO', limit: 5 });
    for (const q of ['days=0', 'days=91', 'limit=101', 'provider=SNAPCHAT', 'mediaType=GIF', 'from=2026-03-01']) {
      expect((await request(app).get(`/v1/stores/${store}/creatives/analysis?${q}`).set('authorization', auth)).status).toBe(400);
    }
  });

  it('reads one ad by uuid and rejects a bad id', async () => {
    const auth = `Bearer ${await token(store)}`;
    const adId = randomUUID();
    expect((await request(app).get(`/v1/stores/${store}/creatives/analysis/${adId}`).set('authorization', auth)).status).toBe(200);
    expect(mocks.detail).toHaveBeenCalledWith(store, adId, { days: 14, limit: 25 });
    expect((await request(app).get(`/v1/stores/${store}/creatives/analysis/not-a-uuid`).set('authorization', auth)).status).toBe(400);
  });
});

describe('Per-creative reads route (AHM-259)', () => {
  it('needs a session and a store membership, and is for people who may see money', async () => {
    expect((await request(app).get(`/v1/stores/${store}/creatives/reads`)).status).toBe(401);
    expect((await request(app).get(`/v1/stores/${randomUUID()}/creatives/reads`).set('authorization', `Bearer ${await token(store)}`)).status).toBe(404);
    const viewer = await issueAccessToken(randomUUID(), [{ storeId: store, role: 'VIEWER' }]);
    expect((await request(app).get(`/v1/stores/${store}/creatives/reads`).set('authorization', `Bearer ${viewer}`)).status).toBe(403);
    expect(mocks.reads).not.toHaveBeenCalled();
  });

  it('reads 25 by default, passes a limit through and rejects a bad one', async () => {
    const auth = `Bearer ${await token(store)}`;
    expect((await request(app).get(`/v1/stores/${store}/creatives/reads`).set('authorization', auth)).status).toBe(200);
    expect(mocks.reads).toHaveBeenLastCalledWith(store, { limit: 25 });
    expect((await request(app).get(`/v1/stores/${store}/creatives/reads?limit=10`).set('authorization', auth)).status).toBe(200);
    expect(mocks.reads).toHaveBeenLastCalledWith(store, { limit: 10 });
    for (const q of ['limit=0', 'limit=61']) expect((await request(app).get(`/v1/stores/${store}/creatives/reads?${q}`).set('authorization', auth)).status).toBe(400);
  });
});
