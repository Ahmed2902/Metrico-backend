import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';
import type * as WhoOwesWhatModule from '../../../src/modules/business-performance/who-owes-what.service.js';

const mocks = vi.hoisted(() => ({ read: vi.fn(), ordersOf: vi.fn(), markPaidUpTo: vi.fn() }));
vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: async () => ({ accessActive: true }) },
}));
vi.mock('../../../src/modules/business-performance/who-owes-what.service.js', async (importOriginal) => ({ ...(await importOriginal<typeof WhoOwesWhatModule>()), whoOwesWhatService: mocks }));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const store = randomUUID();
const user = randomUUID();
const path = `/v1/stores/${store}/business-performance/who-owes-what`;
const auth = async (role: 'OWNER' | 'ADMIN' | 'ANALYST' | 'VIEWER', storeId = store) => `Bearer ${await issueAccessToken(user, [{ storeId, role }])}`;
const body = { party: 'cod', paidUpTo: '2026-03-01' };

beforeEach(() => {
  vi.clearAllMocks();
  for (const mock of Object.values(mocks)) mock.mockResolvedValue({ ok: true });
});

describe('who owes what, who may see and change it', () => {
  it.each([['OWNER', 200, 200], ['ADMIN', 200, 200], ['ANALYST', 200, 403], ['VIEWER', 403, 403]] as const)('%s reads: %i, changes: %i', async (role, read, write) => {
    const authorization = await auth(role);
    expect((await request(app).get(path).set('authorization', authorization)).status).toBe(read);
    expect((await request(app).get(`${path}/orders?party=cod`).set('authorization', authorization)).status).toBe(read);
    expect((await request(app).put(`${path}/paid-up-to`).set('authorization', authorization).send(body)).status).toBe(write);
    expect(mocks.markPaidUpTo.mock.calls).toEqual(write === 200 ? [[store, user, body]] : []);
  });

  it('refuses another store, nobody, bad input and demo writes', async () => {
    const owner = await auth('OWNER');
    expect((await request(app).get(path)).status).toBe(401);
    expect((await request(app).get(path).set('authorization', await auth('OWNER', randomUUID()))).status).toBe(404);
    for (const bad of [{ party: 'cod' }, { party: 'a b', paidUpTo: null }, { party: 'cod', paidUpTo: '2026-02-30' }, { ...body, amount: 5 }]) expect((await request(app).put(`${path}/paid-up-to`).set('authorization', owner).send(bad)).status).toBe(400);
    expect((await request(app).get(`${path}/orders`).set('authorization', owner)).status).toBe(400);
    expect((await request(app).put(`${path}/paid-up-to`).set('authorization', owner).set('x-metrico-data-mode', 'demo').send(body)).status).toBe(409);
    expect(mocks.markPaidUpTo).not.toHaveBeenCalled();
  });
});
