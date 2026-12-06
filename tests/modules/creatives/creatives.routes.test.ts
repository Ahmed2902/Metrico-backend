import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';
import type * as CreativesServiceModule from '../../../src/modules/creatives/creatives.service.js';

const mocks = vi.hoisted(() => ({ requireActive: vi.fn(), top: vi.fn() }));

vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/creatives/creatives.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof CreativesServiceModule>()),
  creativesService: { topCreatives: mocks.top },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string) => issueAccessToken(randomUUID(), [{ storeId, role: 'MEMBER' }]);
const store = randomUUID();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  mocks.top.mockResolvedValue({ items: [] });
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
