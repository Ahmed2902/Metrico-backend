import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';

const mocks = vi.hoisted(() => ({
  requireActive: vi.fn(),
  listRules: vi.fn(),
  setRule: vi.fn(),
  endRule: vi.fn(),
  summary: vi.fn(),
  gateways: vi.fn(),
  orderFees: vi.fn(),
  ruleHistory: vi.fn(),
}));

vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/costs/payment-fee.service.js', () => ({
  paymentFeeService: {
    listRules: mocks.listRules,
    setRule: mocks.setRule,
    endRule: mocks.endRule,
    summary: mocks.summary,
    gateways: mocks.gateways,
    orderFees: mocks.orderFees,
    ruleHistory: mocks.ruleHistory,
  },
  SHOPIFY_PAYMENTS_SCOPE: 'read_shopify_payments_payouts',
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string, role: 'OWNER' | 'ADMIN' | 'ANALYST') => issueAccessToken(randomUUID(), [{ storeId, role }]);
const store = randomUUID();
const base = `/v1/stores/${store}/costs/payment-fees`;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  for (const key of ['listRules', 'setRule', 'endRule', 'summary', 'gateways', 'orderFees', 'ruleHistory'] as const) mocks[key].mockResolvedValue({});
});

describe('payment fee routes (AHM-181)', () => {
  it('requires authentication and hides other stores', async () => {
    expect((await request(app).get(`${base}/summary`)).status).toBe(401);
    expect((await request(app).get(`${base}/summary`).set('authorization', `Bearer ${await token(randomUUID(), 'OWNER')}`)).status).toBe(404);
  });

  it('lets any member read rules, gateways, summary and an order', async () => {
    const auth = `Bearer ${await token(store, 'ANALYST')}`;
    for (const path of ['/rules', '/gateways?days=28', '/summary?days=28', `/orders/${randomUUID()}`, '/rules/paymob/history']) {
      expect((await request(app).get(`${base}${path}`).set('authorization', auth)).status).toBe(200);
    }
  });

  it('only owners and admins change rules', async () => {
    const body = { gatewayName: 'Paymob', percent: 2.5, fixedAmount: 3 };
    expect((await request(app).put(`${base}/rules`).set('authorization', `Bearer ${await token(store, 'ANALYST')}`).send(body)).status).toBe(403);
    expect((await request(app).post(`${base}/rules/paymob/end`).set('authorization', `Bearer ${await token(store, 'ANALYST')}`).send({})).status).toBe(403);
    expect(mocks.setRule).not.toHaveBeenCalled();
    for (const role of ['OWNER', 'ADMIN'] as const) {
      expect((await request(app).put(`${base}/rules`).set('authorization', `Bearer ${await token(store, role)}`).send(body)).status).toBe(200);
    }
  });

  it('rejects a percentage above 100, a negative fee and a bad gateway key', async () => {
    const auth = `Bearer ${await token(store, 'OWNER')}`;
    expect((await request(app).put(`${base}/rules`).set('authorization', auth).send({ gatewayName: 'x', percent: 101 })).status).toBe(400);
    expect((await request(app).put(`${base}/rules`).set('authorization', auth).send({ gatewayName: 'x', percent: 2, fixedAmount: -1 })).status).toBe(400);
    expect((await request(app).get(`${base}/rules/Bad Key!/history`).set('authorization', auth)).status).toBe(400);
    expect(mocks.setRule).not.toHaveBeenCalled();
  });
});
