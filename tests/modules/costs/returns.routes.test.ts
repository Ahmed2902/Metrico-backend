import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';

const mocks = vi.hoisted(() => ({
  requireActive: vi.fn(),
  orderReturn: vi.fn(),
  openReturns: vi.fn(),
  returnSetting: vi.fn(),
  setReturnSetting: vi.fn(),
  setInspection: vi.fn(),
  addCost: vi.fn(),
  productSummary: vi.fn(),
}));

vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/costs/cost.service.js', () => ({ costService: {} }));
vi.mock('../../../src/modules/costs/returns.service.js', () => ({
  returnsService: { useCourierSales: () => undefined, returnSetting: mocks.returnSetting, setReturnSetting: mocks.setReturnSetting, openReturns: mocks.openReturns, orderReturn: mocks.orderReturn, setInspection: mocks.setInspection, addCost: mocks.addCost, productSummary: mocks.productSummary },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string, role: 'OWNER' | 'ADMIN' | 'MEMBER') => issueAccessToken(randomUUID(), [{ storeId, role }]);
const store = randomUUID();
const orderId = randomUUID();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  mocks.orderReturn.mockResolvedValue({ orderId });
  mocks.returnSetting.mockResolvedValue({ backInStockUnlessLost: false, updatedAt: null });
  mocks.setReturnSetting.mockResolvedValue({ backInStockUnlessLost: true, updatedAt: null });
  mocks.openReturns.mockResolvedValue({ total: 0, orders: [] });
  mocks.setInspection.mockResolvedValue({ orderId });
  mocks.addCost.mockResolvedValue({ created: true, orderId });
  mocks.productSummary.mockResolvedValue({ products: [] });
});

describe('returns routes (AHM-183)', () => {
  it.each([
    ['get', 'returns/products'],
    ['get', 'returns/open'],
    ['get', 'returns/setting'],
    ['put', 'returns/setting'],
    ['get', `returns/orders/${orderId}`],
    ['put', `returns/orders/${orderId}/inspection`],
    ['post', `returns/orders/${orderId}/costs`],
  ] as const)('%s /costs/%s needs a session', async (method, path) => {
    expect((await request(app)[method](`/v1/stores/${store}/costs/${path}`)).status).toBe(401);
  });

  it('lets a member read but not record anything', async () => {
    const auth = `Bearer ${await token(store, 'MEMBER')}`;
    expect((await request(app).get(`/v1/stores/${store}/costs/returns/orders/${orderId}`).set('authorization', auth)).status).toBe(200);
    expect((await request(app).get(`/v1/stores/${store}/costs/returns/products?days=7`).set('authorization', auth)).status).toBe(200);
    const inspection = await request(app).put(`/v1/stores/${store}/costs/returns/orders/${orderId}/inspection`).set('authorization', auth).send({ condition: 'LOST' });
    expect(inspection.status).toBe(403);
    const cost = await request(app).post(`/v1/stores/${store}/costs/returns/orders/${orderId}/costs`).set('authorization', auth).send({ component: 'HANDLING', amount: 5, reference: 'INV-1' });
    expect(cost.status).toBe(403);
    expect(mocks.setInspection).not.toHaveBeenCalled();
    expect(mocks.addCost).not.toHaveBeenCalled();
  });

  it('lists open returns for a member, bounded, and refuses half a range', async () => {
    const auth = `Bearer ${await token(store, 'MEMBER')}`;
    const url = `/v1/stores/${store}/costs/returns/open`;
    expect((await request(app).get(url).set('authorization', auth)).status).toBe(200);
    expect(mocks.openReturns).toHaveBeenCalledWith(store, expect.objectContaining({ page: 1, limit: 50 }));
    for (const bad of ['from=2026-03-01', 'limit=101', 'page=0', 'from=2026-02-30&to=2026-03-01'])
      expect((await request(app).get(`${url}?${bad}`).set('authorization', auth)).status).toBe(400);
    expect(mocks.openReturns).toHaveBeenCalledTimes(1);
    expect((await request(app).get(`/v1/stores/${randomUUID()}/costs/returns/open`).set('authorization', auth)).status).toBe(404);
  });

  it('lets a member read the return setting and only who may edit costs change it', async () => {
    const url = `/v1/stores/${store}/costs/returns/setting`;
    const member = `Bearer ${await token(store, 'MEMBER')}`;
    expect((await request(app).get(url).set('authorization', member)).body).toEqual({ backInStockUnlessLost: false, updatedAt: null });
    expect((await request(app).put(url).set('authorization', member).send({ backInStockUnlessLost: true })).status).toBe(403);
    const owner = `Bearer ${await token(store, 'OWNER')}`;
    for (const bad of [{}, { backInStockUnlessLost: 'true' }, { backInStockUnlessLost: true, storeId: randomUUID() }])
      expect((await request(app).put(url).set('authorization', owner).send(bad)).status).toBe(400);
    expect(mocks.setReturnSetting).not.toHaveBeenCalled();
    expect((await request(app).put(url).set('authorization', owner).send({ backInStockUnlessLost: true })).status).toBe(200);
    expect(mocks.setReturnSetting).toHaveBeenCalledWith(store, expect.any(String), true);
  });

  it('records an inspection and a cost for an admin, 201 when new and 200 on a replay', async () => {
    const auth = `Bearer ${await token(store, 'ADMIN')}`;
    const inspection = await request(app).put(`/v1/stores/${store}/costs/returns/orders/${orderId}/inspection`).set('authorization', auth).send({ condition: 'RECOVERABLE', note: 'ok' });
    expect(inspection.status).toBe(200);
    expect(mocks.setInspection).toHaveBeenCalledWith(store, expect.any(String), orderId, { condition: 'RECOVERABLE', note: 'ok' });
    const body = { component: 'RETURN_SHIPPING', amount: 40, currencyCode: 'egp', reference: 'INV-9', eventId: 'e-1' };
    expect((await request(app).post(`/v1/stores/${store}/costs/returns/orders/${orderId}/costs`).set('authorization', auth).send(body)).status).toBe(201);
    expect(mocks.addCost).toHaveBeenCalledWith(store, expect.any(String), orderId, expect.objectContaining({ currencyCode: 'EGP', confirmed: true }));
    mocks.addCost.mockResolvedValueOnce({ created: false, orderId });
    expect((await request(app).post(`/v1/stores/${store}/costs/returns/orders/${orderId}/costs`).set('authorization', auth).send(body)).status).toBe(200);
  });

  it('rejects bad input before it reaches the service', async () => {
    const auth = `Bearer ${await token(store, 'OWNER')}`;
    const url = `/v1/stores/${store}/costs/returns/orders/${orderId}/costs`;
    const bad = [
      { component: 'HANDLING', amount: 5 }, // no reference
      { component: 'HANDLING', amount: 5, reference: '  ' },
      { component: 'NOPE', amount: 5, reference: 'x' },
      { component: 'HANDLING', amount: -5, reference: 'x' }, // negative without a reversal target
      { component: 'HANDLING', amount: 5, reference: 'x', currencyCode: 'EGPP' },
    ];
    for (const body of bad) expect((await request(app).post(url).set('authorization', auth).send(body)).status).toBe(400);
    expect((await request(app).put(`/v1/stores/${store}/costs/returns/orders/${orderId}/inspection`).set('authorization', auth).send({ condition: 'BROKEN' })).status).toBe(400);
    expect((await request(app).get(`/v1/stores/${store}/costs/returns/orders/not-a-uuid`).set('authorization', auth)).status).toBe(400);
    expect(mocks.addCost).not.toHaveBeenCalled();
    expect(mocks.setInspection).not.toHaveBeenCalled();
  });

  it('accepts a negative amount that says which event it reverses', async () => {
    const auth = `Bearer ${await token(store, 'OWNER')}`;
    const res = await request(app).post(`/v1/stores/${store}/costs/returns/orders/${orderId}/costs`).set('authorization', auth).send({ component: 'HANDLING', amount: -5, reference: 'credit note', reverses: 'e-1' });
    expect(res.status).toBe(201);
  });

  it("hides another store's returns", async () => {
    const res = await request(app).get(`/v1/stores/${randomUUID()}/costs/returns/products`).set('authorization', `Bearer ${await token(store, 'OWNER')}`);
    expect(res.status).toBe(404);
  });
});
