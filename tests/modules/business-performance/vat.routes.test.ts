import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';
import type * as VatModule from '../../../src/modules/business-performance/vat.service.js';

const mocks = vi.hoisted(() => ({ read: vi.fn(), months: vi.fn(), addInvoice: vi.fn(), removeInvoice: vi.fn() }));
vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: async () => ({ accessActive: true }) },
}));
vi.mock('../../../src/modules/business-performance/vat.service.js', async (importOriginal) => ({ ...(await importOriginal<typeof VatModule>()), vatService: mocks }));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const store = randomUUID();
const user = randomUUID();
const invoice = randomUUID();
const path = `/v1/stores/${store}/business-performance/vat`;
const auth = async (role: 'OWNER' | 'ADMIN' | 'ANALYST' | 'VIEWER', storeId = store) => `Bearer ${await issueAccessToken(user, [{ storeId, role }])}`;
const body = { date: '2026-03-01', name: 'Meta ads', vatAmount: 12.5 };

beforeEach(() => {
  vi.clearAllMocks();
  for (const mock of [mocks.read, mocks.months, mocks.removeInvoice]) mock.mockResolvedValue({ ok: true });
  mocks.addInvoice.mockResolvedValue({ invoice: { id: invoice }, created: true });
});

describe('VAT, who may see and change it', () => {
  it.each([['OWNER', 200, 201, 200], ['ADMIN', 200, 201, 200], ['ANALYST', 200, 403, 403], ['VIEWER', 403, 403, 403]] as const)('%s reads: %i, adds: %i, removes: %i', async (role, read, add, remove) => {
    const authorization = await auth(role);
    expect((await request(app).get(`${path}?month=2026-03`).set('authorization', authorization)).status).toBe(read);
    expect((await request(app).get(`${path}/months?from=2026-01&to=2026-03`).set('authorization', authorization)).status).toBe(read);
    expect((await request(app).post(`${path}/invoices`).set('authorization', authorization).send(body)).status).toBe(add);
    expect((await request(app).delete(`${path}/invoices/${invoice}`).set('authorization', authorization)).status).toBe(remove);
    expect(mocks.addInvoice.mock.calls).toEqual(add === 201 ? [[store, user, body]] : []);
    expect(mocks.removeInvoice.mock.calls).toEqual(remove === 200 ? [[store, user, invoice]] : []);
  });

  it('refuses another store, nobody, bad input and demo writes', async () => {
    const owner = await auth('OWNER');
    expect((await request(app).get(path)).status).toBe(401);
    expect((await request(app).get(path).set('authorization', await auth('OWNER', randomUUID()))).status).toBe(404);
    expect((await request(app).get(`${path}?month=2026-13`).set('authorization', owner)).status).toBe(400);
    for (const bad of [{}, { ...body, vatAmount: 0 }, { ...body, vatAmount: -1 }, { ...body, date: '2026-02-30' }, { ...body, name: ' ' }, { ...body, amount: 5 }]) expect((await request(app).post(`${path}/invoices`).set('authorization', owner).send(bad)).status).toBe(400);
    expect((await request(app).delete(`${path}/invoices/1`).set('authorization', owner)).status).toBe(400);
    expect((await request(app).post(`${path}/invoices`).set('authorization', owner).set('x-metrico-data-mode', 'demo').send(body)).status).toBe(409);
    expect(mocks.addInvoice).not.toHaveBeenCalled();
  });

  it('answers a repeated request with 200', async () => {
    mocks.addInvoice.mockResolvedValue({ invoice: { id: invoice }, created: false });
    expect((await request(app).post(`${path}/invoices`).set('authorization', await auth('OWNER')).send({ ...body, clientRequestId: randomUUID() })).status).toBe(200);
  });
});
