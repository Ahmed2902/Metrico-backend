import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';

const mocks = vi.hoisted(() => ({ requireActive: vi.fn(), create: vi.fn(), list: vi.fn(), plan: vi.fn(), setPaid: vi.fn() }));
vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive, requireEntitlement: mocks.requireActive },
}));
vi.mock('../../../src/modules/inventory/purchase.service.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  stockPurchaseService: { create: mocks.create, list: mocks.list, setPaid: mocks.setPaid },
}));
vi.mock('../../../src/modules/inventory/buying-plan.service.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  buyingPlanService: { read: mocks.plan },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const store = randomUUID();
const base = `/v1/stores/${store}/inventory`;
const auth = async () => `Bearer ${await issueAccessToken(randomUUID(), [{ storeId: store, role: 'OWNER' }])}`;
const body = { supplierName: null, status: 'PLANNED', orderDate: '2026-03-08', expectedArrivalDate: null, notes: null, lines: [{ variantId: null, title: 'Bags', units: 1, unitCost: null }] };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true, entitlements: {} });
});

describe('stock purchase routes', () => {
  it('answer 201 for a new purchase and 200 for a repeated request', async () => {
    mocks.create.mockResolvedValueOnce({ purchase: { id: 'a' }, created: true }).mockResolvedValueOnce({ purchase: { id: 'a' }, created: false });
    const send = async () => request(app).post(`${base}/purchases`).set('authorization', await auth()).send(body);
    const [first, again] = [await send(), await send()];
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.body).toEqual({ id: 'a' });
    expect(mocks.create.mock.calls[0]![0]).toBe(store);
  });

  it('refuse a body with unknown fields before the service runs', async () => {
    const response = await request(app).post(`${base}/purchases`).set('authorization', await auth()).send({ ...body, storeId: randomUUID() });
    expect(response.status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('are matched before the variant route, with the cover days checked', async () => {
    mocks.plan.mockResolvedValue({ currency: 'EGP' });
    const get = async (query: string) => request(app).get(`${base}/buying-plan${query}`).set('authorization', await auth());
    expect((await get('')).status).toBe(200);
    expect(mocks.plan).toHaveBeenCalledWith(store, { coverDays: 30 });
    expect((await get('?coverDays=6')).status).toBe(400);
    expect((await get('?coverDays=121')).status).toBe(400);
  });

  it('pass null on to mark a payment unpaid', async () => {
    mocks.setPaid.mockResolvedValue({ id: 'a' });
    const [id, paymentId] = [randomUUID(), randomUUID()];
    expect((await request(app).post(`${base}/purchases/${id}/payments/${paymentId}/paid`).set('authorization', await auth()).send({ paidDate: null })).status).toBe(200);
    expect(mocks.setPaid).toHaveBeenCalledWith(store, id, paymentId, null);
  });
});
