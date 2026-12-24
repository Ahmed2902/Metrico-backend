import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';
import type * as PriceChangesModule from '../../../src/modules/business-performance/price-changes.service.js';

const mocks = vi.hoisted(() => ({ requireActive: vi.fn(), read: vi.fn() }));
vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/business-performance/price-changes.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof PriceChangesModule>()),
  priceChangesService: { read: mocks.read, recent: vi.fn() },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const store = randomUUID();
const url = `/v1/stores/${store}/business-performance/price-changes`;
const auth = async (storeId = store, role: 'OWNER' | 'VIEWER' = 'OWNER') => `Bearer ${await issueAccessToken(randomUUID(), [{ storeId, role }])}`;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  mocks.read.mockResolvedValue({ items: [] });
});

describe('GET price changes', () => {
  it('needs a session, a membership and the right to see money', async () => {
    expect((await request(app).get(url)).status).toBe(401);
    expect((await request(app).get(url).set('authorization', await auth(randomUUID()))).status).toBe(404);
    expect((await request(app).get(url).set('authorization', await auth(store, 'VIEWER'))).status).toBe(403);
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('passes defaults and filters through and rejects values outside the bounds', async () => {
    const authorization = await auth();
    expect((await request(app).get(url).set('authorization', authorization)).status).toBe(200);
    expect(mocks.read).toHaveBeenCalledWith(store, { days: 90, page: 1, limit: 20 });
    const productId = randomUUID();
    await request(app).get(`${url}?days=7&productId=${productId}&page=2&limit=100`).set('authorization', authorization);
    expect(mocks.read).toHaveBeenLastCalledWith(store, { days: 7, productId, page: 2, limit: 100 });
    for (const bad of ['days=6', 'days=366', 'limit=101', 'page=0', 'productId=nope']) expect((await request(app).get(`${url}?${bad}`).set('authorization', authorization)).status, bad).toBe(400);
  });
});
