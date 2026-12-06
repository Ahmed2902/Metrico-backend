import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';

const mocks = vi.hoisted(() => ({
  requireActive: vi.fn(),
  listFixed: vi.fn(),
  createFixed: vi.fn(),
  changeFixed: vi.fn(),
  endFixed: vi.fn(),
  fixedHistory: vi.fn(),
  listOneOffs: vi.fn(),
  createOneOff: vi.fn(),
  voidOneOff: vi.fn(),
  operating: vi.fn(),
}));

vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/costs/operating-cost.service.js', () => ({
  operatingCostService: {
    listFixed: mocks.listFixed,
    createFixed: mocks.createFixed,
    changeFixed: mocks.changeFixed,
    endFixed: mocks.endFixed,
    fixedHistory: mocks.fixedHistory,
    listOneOffs: mocks.listOneOffs,
    createOneOff: mocks.createOneOff,
    voidOneOff: mocks.voidOneOff,
    operating: mocks.operating,
  },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string, role: 'OWNER' | 'ADMIN' | 'MEMBER') => issueAccessToken(randomUUID(), [{ storeId, role }]);
const store = randomUUID();
const base = `/v1/stores/${store}/costs`;
const valid = { name: 'Rent', amount: 9000, startMonth: '2026-03' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  for (const key of ['listFixed', 'createFixed', 'changeFixed', 'endFixed', 'fixedHistory', 'listOneOffs', 'createOneOff', 'voidOneOff', 'operating'] as const)
    mocks[key].mockResolvedValue({});
});

describe('fixed cost and one-off routes (AHM-182)', () => {
  it('requires authentication and hides other stores', async () => {
    expect((await request(app).get(`${base}/operating`)).status).toBe(401);
    expect((await request(app).get(`${base}/operating`).set('authorization', `Bearer ${await token(randomUUID(), 'OWNER')}`)).status).toBe(404);
  });

  it('lets any member read', async () => {
    const auth = `Bearer ${await token(store, 'MEMBER')}`;
    for (const path of ['/fixed', '/operating?days=28', '/one-offs?days=28', `/fixed/${randomUUID()}/history`]) {
      expect((await request(app).get(`${base}${path}`).set('authorization', auth)).status).toBe(200);
    }
  });

  it('only owners and admins write', async () => {
    const member = `Bearer ${await token(store, 'MEMBER')}`;
    expect((await request(app).post(`${base}/fixed`).set('authorization', member).send(valid)).status).toBe(403);
    expect((await request(app).post(`${base}/one-offs`).set('authorization', member).send({ name: 'x', amount: 1, expenseDate: '2026-03-01' })).status).toBe(403);
    expect((await request(app).delete(`${base}/one-offs/${randomUUID()}`).set('authorization', member)).status).toBe(403);
    expect(mocks.createFixed).not.toHaveBeenCalled();
    for (const role of ['OWNER', 'ADMIN'] as const) {
      expect((await request(app).post(`${base}/fixed`).set('authorization', `Bearer ${await token(store, role)}`).send(valid)).status).toBe(201);
    }
  });

  it('rejects a bad month, an impossible date, a negative amount and an end before the start', async () => {
    const auth = `Bearer ${await token(store, 'OWNER')}`;
    const post = (path: string, body: object) => request(app).post(`${base}${path}`).set('authorization', auth).send(body);
    expect((await post('/fixed', { ...valid, startMonth: '2026-13' })).status).toBe(400);
    expect((await post('/fixed', { ...valid, amount: -1 })).status).toBe(400);
    expect((await post('/fixed', { ...valid, endMonth: '2026-01' })).status).toBe(400);
    expect((await post('/one-offs', { name: 'x', amount: 1, expenseDate: '2026-02-30' })).status).toBe(400);
    expect((await post(`/fixed/${randomUUID()}/end`, { lastMonth: 'soon' })).status).toBe(400);
    expect(mocks.createFixed).not.toHaveBeenCalled();
    expect(mocks.createOneOff).not.toHaveBeenCalled();
  });
});
