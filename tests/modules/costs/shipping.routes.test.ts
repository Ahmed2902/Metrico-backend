import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';

const mocks = vi.hoisted(() => ({
  requireActive: vi.fn(),
  getSetting: vi.fn(),
  setSetting: vi.fn(),
  summary: vi.fn(),
  orderShipping: vi.fn(),
}));

vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/costs/shipping.service.js', () => ({
  shippingCostService: {
    getSetting: mocks.getSetting,
    setSetting: mocks.setSetting,
    summary: mocks.summary,
    orderShipping: mocks.orderShipping,
  },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string, role: 'OWNER' | 'ADMIN' | 'ANALYST') => issueAccessToken(randomUUID(), [{ storeId, role }]);
const store = randomUUID();
const base = `/v1/stores/${store}/costs/shipping`;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  mocks.getSetting.mockResolvedValue({ confirmed: false });
  mocks.setSetting.mockResolvedValue({ id: 's' });
  mocks.summary.mockResolvedValue({ orders: 0 });
  mocks.orderShipping.mockResolvedValue({ orderId: 'o' });
});

describe('shipping cost routes (AHM-180)', () => {
  it('requires authentication', async () => {
    expect((await request(app).get(`${base}/setting`)).status).toBe(401);
  });

  it('lets any member read the setting, summary and an order', async () => {
    const auth = `Bearer ${await token(store, 'ANALYST')}`;
    expect((await request(app).get(`${base}/setting`).set('authorization', auth)).status).toBe(200);
    expect((await request(app).get(`${base}/summary?days=28`).set('authorization', auth)).status).toBe(200);
    expect((await request(app).get(`${base}/orders/${randomUUID()}`).set('authorization', auth)).status).toBe(200);
  });

  it('only owners and admins change the setting', async () => {
    const body = { source: 'SHOPIFY_SHIPPING_CHARGE' };
    const member = await request(app).put(`${base}/setting`).set('authorization', `Bearer ${await token(store, 'ANALYST')}`).send(body);
    expect(member.status).toBe(403);
    expect(mocks.setSetting).not.toHaveBeenCalled();
    for (const role of ['OWNER', 'ADMIN'] as const) {
      const res = await request(app).put(`${base}/setting`).set('authorization', `Bearer ${await token(store, role)}`).send(body);
      expect(res.status).toBe(200);
    }
  });

  it('rejects a merchant rule without an amount and amounts on other sources', async () => {
    const auth = `Bearer ${await token(store, 'OWNER')}`;
    expect((await request(app).put(`${base}/setting`).set('authorization', auth).send({ source: 'MERCHANT_RULE' })).status).toBe(400);
    expect((await request(app).put(`${base}/setting`).set('authorization', auth).send({ source: 'COURIER', defaultAmount: 5 })).status).toBe(400);
    expect(mocks.setSetting).not.toHaveBeenCalled();
  });

  it('hides another store', async () => {
    const res = await request(app).get(`${base}/setting`).set('authorization', `Bearer ${await token(randomUUID(), 'OWNER')}`);
    expect(res.status).toBe(404);
  });
});
