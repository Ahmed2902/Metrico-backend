import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';
import type * as MonthClosingModule from '../../../src/modules/business-performance/month-closing.service.js';

const mocks = vi.hoisted(() => ({ read: vi.fn(), close: vi.fn(), reopen: vi.fn() }));
vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: async () => ({ accessActive: true }) },
}));
vi.mock('../../../src/modules/business-performance/month-closing.service.js', async (importOriginal) => ({ ...(await importOriginal<typeof MonthClosingModule>()), monthClosingService: mocks }));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const store = randomUUID();
const user = randomUUID();
const path = `/v1/stores/${store}/business-performance/profit-and-loss/closing`;
const auth = async (role: 'OWNER' | 'ADMIN' | 'ANALYST' | 'VIEWER', storeId = store) => `Bearer ${await issueAccessToken(user, [{ storeId, role }])}`;
const close = { month: '2026-03', fingerprint: 'a'.repeat(32) };

beforeEach(() => {
  vi.clearAllMocks();
  for (const mock of Object.values(mocks)) mock.mockResolvedValue({ month: '2026-03' });
});

describe('closing a month, who may do it', () => {
  it.each([['OWNER', 201], ['ADMIN', 201], ['ANALYST', 403], ['VIEWER', 403]] as const)('%s closes: %i', async (role, status) => {
    expect((await request(app).post(path).set('authorization', await auth(role)).send(close)).status).toBe(status);
    expect((await request(app).post(`${path}/reopen`).set('authorization', await auth(role)).send({ month: '2026-03', reason: 'Late bill' })).status).toBe(status === 201 ? 200 : 403);
    expect(mocks.close).toHaveBeenCalledTimes(status === 201 ? 1 : 0);
    if (status === 201) expect(mocks.close).toHaveBeenCalledWith(store, user, { ...close, acceptMissing: false });
  });

  it('an Analyst reads it, a Viewer and another store do not', async () => {
    expect((await request(app).get(`${path}?month=2026-03`).set('authorization', await auth('ANALYST'))).status).toBe(200);
    expect((await request(app).get(`${path}?month=2026-03`).set('authorization', await auth('VIEWER'))).status).toBe(403);
    expect((await request(app).post(path).set('authorization', await auth('OWNER', randomUUID())).send(close)).status).toBe(404);
    expect((await request(app).get(path)).status).toBe(401);
    expect(mocks.close).not.toHaveBeenCalled();
  });

  it('refuses bad input and demo writes', async () => {
    const owner = await auth('OWNER');
    for (const body of [{ month: '2026-13', fingerprint: close.fingerprint }, { month: '2026-03' }, { ...close, figures: {} }]) expect((await request(app).post(path).set('authorization', owner).send(body)).status).toBe(400);
    expect((await request(app).get(path).set('authorization', owner)).status).toBe(400);
    const demo = await request(app).post(path).set('authorization', owner).set('x-metrico-data-mode', 'demo').send(close);
    expect([demo.status, mocks.close.mock.calls.length]).toEqual([409, 0]);
  });
});
