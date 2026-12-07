import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';
import type * as InventoryServiceModule from '../../../src/modules/inventory/inventory.service.js';

const mocks = vi.hoisted(() => ({ requireActive: vi.fn(), list: vi.fn(), detail: vi.fn(), locations: vi.fn(), setLocation: vi.fn(), demandList: vi.fn(), demandDetail: vi.fn(), planSettings: vi.fn(), planResolve: vi.fn(), planSet: vi.fn(), planRemove: vi.fn(), planHistory: vi.fn(), forecastList: vi.fn(), forecastDetail: vi.fn(), valuationRead: vi.fn() }));

vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/inventory/inventory.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof InventoryServiceModule>()),
  inventoryService: { list: mocks.list, detail: mocks.detail, locations: mocks.locations, setLocation: mocks.setLocation },
}));

vi.mock('../../../src/modules/inventory/demand.service.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  demandService: { list: mocks.demandList, detail: mocks.demandDetail },
}));

vi.mock('../../../src/modules/inventory/planning.service.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  planningService: { settings: mocks.planSettings, resolve: mocks.planResolve, setOverride: mocks.planSet, removeOverride: mocks.planRemove, history: mocks.planHistory },
}));

vi.mock('../../../src/modules/inventory/forecast.service.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  forecastService: { list: mocks.forecastList, detail: mocks.forecastDetail },
}));

vi.mock('../../../src/modules/inventory/valuation.service.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  valuationService: { read: mocks.valuationRead },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string, role: 'OWNER' | 'ADMIN' | 'MEMBER' = 'MEMBER') => issueAccessToken(randomUUID(), [{ storeId, role }]);
const store = randomUUID();
const id = randomUUID();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  for (const fn of [mocks.list, mocks.detail, mocks.locations, mocks.setLocation, mocks.demandList, mocks.demandDetail, mocks.planSettings, mocks.planResolve, mocks.planSet, mocks.planRemove, mocks.planHistory, mocks.forecastList, mocks.forecastDetail, mocks.valuationRead]) fn.mockResolvedValue({ contractVersion: '1' });
});

describe('Inventory routes (AHM-196)', () => {
  it('need a session and a store membership', async () => {
    expect((await request(app).get(`/v1/stores/${store}/inventory`)).status).toBe(401);
    expect((await request(app).get(`/v1/stores/${randomUUID()}/inventory`).set('authorization', `Bearer ${await token(store)}`)).status).toBe(404);
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it('serve the list, one variant and the locations to a member', async () => {
    const auth = `Bearer ${await token(store)}`;
    expect((await request(app).get(`/v1/stores/${store}/inventory?limit=10&sort=available_asc&state=KNOWN`).set('authorization', auth)).status).toBe(200);
    expect(mocks.list).toHaveBeenCalledWith(store, expect.objectContaining({ limit: '10', sort: 'available_asc', state: 'KNOWN' }));
    expect((await request(app).get(`/v1/stores/${store}/inventory/${id}?days=14`).set('authorization', auth)).status).toBe(200);
    expect(mocks.detail).toHaveBeenCalledWith(store, id, expect.objectContaining({ days: '14' }));
    expect((await request(app).get(`/v1/stores/${store}/inventory/locations`).set('authorization', auth)).status).toBe(200);
    expect(mocks.locations).toHaveBeenCalledWith(store);
    expect((await request(app).get(`/v1/stores/${store}/inventory/not-a-uuid`).set('authorization', auth)).status).toBe(400);
  });

  it('lets only an owner or admin choose which locations count, and validates the body', async () => {
    const path = `/v1/stores/${store}/inventory/locations/${id}`;
    expect((await request(app).patch(path).set('authorization', `Bearer ${await token(store, 'MEMBER')}`).send({ countsTowardStock: true })).status).toBe(403);
    expect(mocks.setLocation).not.toHaveBeenCalled();
    const admin = `Bearer ${await token(store, 'ADMIN')}`;
    expect((await request(app).patch(path).set('authorization', admin).send({ countsTowardStock: false })).status).toBe(200);
    expect(mocks.setLocation).toHaveBeenLastCalledWith(store, id, false);
    expect((await request(app).patch(path).set('authorization', admin).send({ countsTowardStock: null })).status).toBe(200);
    expect(mocks.setLocation).toHaveBeenLastCalledWith(store, id, null);
    for (const body of [{}, { countsTowardStock: 'yes' }, { countsTowardStock: true, extra: 1 }]) {
      expect((await request(app).patch(path).set('authorization', admin).send(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await request(app).patch(`/v1/stores/${store}/inventory/locations/nope`).set('authorization', admin).send({ countsTowardStock: true })).status).toBe(400);
  });
});

describe('Demand routes (AHM-197)', () => {
  it('need a session, and are not mistaken for a variant id', async () => {
    expect((await request(app).get(`/v1/stores/${store}/inventory/demand`)).status).toBe(401);
    const auth = `Bearer ${await token(store)}`;
    expect((await request(app).get(`/v1/stores/${store}/inventory/demand?limit=10&sort=units90_desc&includeNoDemand=true`).set('authorization', auth)).status).toBe(200);
    expect(mocks.demandList).toHaveBeenCalledWith(store, expect.objectContaining({ limit: '10', sort: 'units90_desc', includeNoDemand: 'true' }));
    expect(mocks.detail).not.toHaveBeenCalled();
    expect((await request(app).get(`/v1/stores/${store}/inventory/demand/${id}`).set('authorization', auth)).status).toBe(200);
    expect(mocks.demandDetail).toHaveBeenCalledWith(store, id);
    expect((await request(app).get(`/v1/stores/${store}/inventory/demand/not-a-uuid`).set('authorization', auth)).status).toBe(400);
  });
});

describe('Planning routes (AHM-198)', () => {
  const base = `/v1/stores/${store}/inventory/planning`;

  it('are readable by any member and need a session', async () => {
    expect((await request(app).get(base)).status).toBe(401);
    const auth = `Bearer ${await token(store)}`;
    expect((await request(app).get(base).set('authorization', auth)).status).toBe(200);
    expect(mocks.planSettings).toHaveBeenCalledWith(store);
    expect((await request(app).get(`${base}/variants/${id}`).set('authorization', auth)).status).toBe(200);
    expect(mocks.planResolve).toHaveBeenCalledWith(store, id);
    expect((await request(app).get(`${base}/variants/nope`).set('authorization', auth)).status).toBe(400);
    expect((await request(app).get(`${base}/history?limit=5&page=2`).set('authorization', auth)).status).toBe(200);
    expect(mocks.planHistory).toHaveBeenCalledWith(store, { limit: 5, page: 2 });
    expect((await request(app).get(`${base}/history?limit=500`).set('authorization', auth)).status).toBe(400);
    expect(mocks.detail).not.toHaveBeenCalled();
  });

  it('let only an owner or admin change or remove an override', async () => {
    const body = { variantId: id, leadTimeDays: 20 };
    expect((await request(app).put(`${base}/overrides`).set('authorization', `Bearer ${await token(store, 'MEMBER')}`).send(body)).status).toBe(403);
    expect((await request(app).delete(`${base}/overrides/${id}`).set('authorization', `Bearer ${await token(store, 'MEMBER')}`)).status).toBe(403);
    expect(mocks.planSet).not.toHaveBeenCalled();
    const admin = `Bearer ${await token(store, 'ADMIN')}`;
    expect((await request(app).put(`${base}/overrides`).set('authorization', admin).send(body)).status).toBe(200);
    expect(mocks.planSet).toHaveBeenCalledWith(store, expect.any(String), body);
    expect((await request(app).delete(`${base}/overrides/${id}`).set('authorization', admin)).status).toBe(200);
    expect(mocks.planRemove).toHaveBeenCalledWith(store, expect.any(String), id);
    expect((await request(app).delete(`${base}/overrides/nope`).set('authorization', admin)).status).toBe(400);
  });
});

describe('Forecast routes (AHM-199)', () => {
  it('need a session, pass the query on, and are not mistaken for a variant id', async () => {
    expect((await request(app).get(`/v1/stores/${store}/inventory/forecast`)).status).toBe(401);
    const auth = `Bearer ${await token(store)}`;
    expect((await request(app).get(`/v1/stores/${store}/inventory/forecast?status=REORDER_NOW&sort=days_of_cover_asc&limit=5`).set('authorization', auth)).status).toBe(200);
    expect(mocks.forecastList).toHaveBeenCalledWith(store, expect.objectContaining({ status: 'REORDER_NOW', sort: 'days_of_cover_asc', limit: '5' }));
    expect(mocks.detail).not.toHaveBeenCalled();
    expect((await request(app).get(`/v1/stores/${store}/inventory/forecast/${id}`).set('authorization', auth)).status).toBe(200);
    expect(mocks.forecastDetail).toHaveBeenCalledWith(store, id);
    expect((await request(app).get(`/v1/stores/${store}/inventory/forecast/not-a-uuid`).set('authorization', auth)).status).toBe(400);
  });
});

describe('Valuation route (AHM-200)', () => {
  it('needs a session, passes the query on, and is not mistaken for a variant id', async () => {
    expect((await request(app).get(`/v1/stores/${store}/inventory/valuation`)).status).toBe(401);
    const auth = `Bearer ${await token(store)}`;
    expect((await request(app).get(`/v1/stores/${store}/inventory/valuation?groupBy=product&slowMovingDays=60&onlySlowMoving=true`).set('authorization', auth)).status).toBe(200);
    expect(mocks.valuationRead).toHaveBeenCalledWith(store, expect.objectContaining({ groupBy: 'product', slowMovingDays: '60', onlySlowMoving: 'true' }));
    expect(mocks.detail).not.toHaveBeenCalled();
  });
});
