import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';

const mocks = vi.hoisted(() => ({
  requireActive: vi.fn(),
  setOverride: vi.fn(),
  listOverrides: vi.fn(),
  createItem: vi.fn(),
  newItemVersion: vi.fn(),
  endItem: vi.fn(),
  coverage: vi.fn(),
}));

vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/costs/cost.service.js', () => ({
  costService: {
    setOverride: mocks.setOverride,
    listOverrides: mocks.listOverrides,
    createItem: mocks.createItem,
    newItemVersion: mocks.newItemVersion,
    endItem: mocks.endItem,
    coverage: mocks.coverage,
  },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string, role: 'OWNER' | 'ADMIN' | 'ANALYST') => issueAccessToken(randomUUID(), [{ storeId, role }]);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  mocks.listOverrides.mockResolvedValue([]);
  mocks.setOverride.mockResolvedValue({ id: 'o' });
  mocks.createItem.mockResolvedValue({ itemKey: 'k' });
  mocks.coverage.mockResolvedValue({ orders: 0 });
});

const store = randomUUID();
const variant = randomUUID();

describe('cost routes (AHM-179)', () => {
  it.each([
    ['get', 'cogs-overrides'],
    ['put', 'cogs-overrides'],
    ['get', 'items'],
    ['post', 'items'],
    ['get', 'coverage'],
    ['get', `orders/${randomUUID()}`],
  ] as const)('%s /costs/%s needs a session', async (method, path) => {
    expect((await request(app)[method](`/v1/stores/${store}/costs/${path}`)).status).toBe(401);
  });

  it('lets a member read but not change anything', async () => {
    const auth = `Bearer ${await token(store, 'ANALYST')}`;
    expect((await request(app).get(`/v1/stores/${store}/costs/cogs-overrides`).set('authorization', auth)).status).toBe(200);
    expect((await request(app).get(`/v1/stores/${store}/costs/coverage?days=7`).set('authorization', auth)).status).toBe(200);
    const write = await request(app).put(`/v1/stores/${store}/costs/cogs-overrides`).set('authorization', auth).send({ scopeType: 'VARIANT', scopeId: variant, amount: 5 });
    expect(write.status).toBe(403);
    const item = await request(app).post(`/v1/stores/${store}/costs/items`).set('authorization', auth).send({ name: 'Box', category: 'COGS', basis: 'PER_ORDER', amount: 8 });
    expect(item.status).toBe(403);
    expect(mocks.setOverride).not.toHaveBeenCalled();
    expect(mocks.createItem).not.toHaveBeenCalled();
  });

  it('lets an admin set an override and create an item, with the actor recorded', async () => {
    const auth = `Bearer ${await token(store, 'ADMIN')}`;
    const set = await request(app).put(`/v1/stores/${store}/costs/cogs-overrides`).set('authorization', auth).send({ scopeType: 'VARIANT', scopeId: variant, amount: 5, currencyCode: 'egp', effectiveFrom: '2026-03-01T00:00:00Z' });
    expect(set.status).toBe(200);
    expect(mocks.setOverride).toHaveBeenCalledWith(store, expect.any(String), expect.objectContaining({ scopeId: variant, amount: 5, currencyCode: 'EGP' }));
    const created = await request(app).post(`/v1/stores/${store}/costs/items`).set('authorization', auth).send({ name: 'Box', category: 'COGS', basis: 'PER_ORDER', amount: 8 });
    expect(created.status).toBe(201);
  });

  it('rejects bad input before it reaches the service', async () => {
    const auth = `Bearer ${await token(store, 'OWNER')}`;
    const bad = [
      { scopeType: 'VARIANT', scopeId: variant, amount: -1 },
      { scopeType: 'VARIANT', scopeId: 'not-a-uuid', amount: 1 },
      { scopeType: 'ALL', scopeId: variant, amount: 1 },
    ];
    for (const body of bad) expect((await request(app).put(`/v1/stores/${store}/costs/cogs-overrides`).set('authorization', auth).send(body)).status).toBe(400);
    const items = [
      { name: 'x', category: 'COGS', basis: 'PERCENT_OF_REVENUE', amount: 150 },
      { name: 'x', category: 'COGS', basis: 'PER_UNIT', amount: 5, scopeType: 'PRODUCT' },
      { name: 'x', category: 'NOPE', basis: 'PER_UNIT', amount: 5 },
      { name: '', category: 'COGS', basis: 'PER_UNIT', amount: 5 },
    ];
    for (const body of items) expect((await request(app).post(`/v1/stores/${store}/costs/items`).set('authorization', auth).send(body)).status).toBe(400);
    expect(mocks.setOverride).not.toHaveBeenCalled();
    expect(mocks.createItem).not.toHaveBeenCalled();
  });

  it("hides another store's costs", async () => {
    const res = await request(app).get(`/v1/stores/${randomUUID()}/costs/items`).set('authorization', `Bearer ${await token(store, 'OWNER')}`);
    expect(res.status).toBe(404);
  });
});
