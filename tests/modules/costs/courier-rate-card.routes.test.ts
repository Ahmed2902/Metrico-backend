import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';

const mocks = vi.hoisted(() => ({ requireActive: vi.fn(), get: vi.fn(), set: vi.fn(), read: vi.fn() }));

vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/costs/courier-rate-card.service.js', () => ({ courierRateCardService: { get: mocks.get, set: mocks.set } }));
vi.mock('../../../src/modules/costs/courier-fee-check.service.js', () => ({ courierFeeCheckService: { read: mocks.read } }));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string, role: 'OWNER' | 'ADMIN' | 'ANALYST') => issueAccessToken(randomUUID(), [{ storeId, role }]);
const store = randomUUID();
const base = `/v1/stores/${store}/costs/shipping`;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  mocks.get.mockResolvedValue({ configured: false });
  mocks.set.mockResolvedValue({ configured: true });
  mocks.read.mockResolvedValue({ state: 'NO_RATE_CARD', flags: [] });
});

describe('courier rate card and overcharge routes (AHM-275)', () => {
  it('requires authentication and hides another store', async () => {
    expect((await request(app).get(`${base}/rate-card`)).status).toBe(401);
    expect((await request(app).get(`${base}/overcharges`).set('authorization', `Bearer ${await token(randomUUID(), 'OWNER')}`)).status).toBe(404);
  });

  it('lets a member who sees money read the card and the overcharges, and validates the window', async () => {
    const auth = `Bearer ${await token(store, 'ANALYST')}`;
    expect((await request(app).get(`${base}/rate-card`).set('authorization', auth)).status).toBe(200);
    expect((await request(app).get(`${base}/overcharges?days=14`).set('authorization', auth)).status).toBe(200);
    expect(mocks.read).toHaveBeenLastCalledWith(store, expect.objectContaining({ days: 14 }));
    expect((await request(app).get(`${base}/overcharges?days=0`).set('authorization', auth)).status).toBe(400);
  });

  it('only owners and admins change the card', async () => {
    const body = { deliveryFee: 60, codPercent: 2, regions: [{ regionKey: 'EG-ALX', deliveryFee: 80 }] };
    const member = await request(app).put(`${base}/rate-card`).set('authorization', `Bearer ${await token(store, 'ANALYST')}`).send(body);
    expect(member.status).toBe(403);
    expect(mocks.set).not.toHaveBeenCalled();
    for (const role of ['OWNER', 'ADMIN'] as const) {
      expect((await request(app).put(`${base}/rate-card`).set('authorization', `Bearer ${await token(store, role)}`).send(body)).status).toBe(200);
    }
  });

  it('rejects an empty card, both COD kinds on one set, a repeated region and a percentage above 100', async () => {
    const auth = `Bearer ${await token(store, 'OWNER')}`;
    const put = (body: unknown) => request(app).put(`${base}/rate-card`).set('authorization', auth).send(body as object);
    expect((await put({})).status).toBe(400);
    expect((await put({ codFlat: 10, codPercent: 2 })).status).toBe(400);
    expect((await put({ regions: [{ regionKey: 'EG-C', deliveryFee: 1 }, { regionKey: 'EG-C', deliveryFee: 2 }] })).status).toBe(400);
    expect((await put({ regions: [{ regionKey: 'EG-C' }] })).status).toBe(400);
    expect((await put({ codPercent: 150 })).status).toBe(400);
    expect((await put({ deliveryFee: -1 })).status).toBe(400);
    expect(mocks.set).not.toHaveBeenCalled();
  });
});
