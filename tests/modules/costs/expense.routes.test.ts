import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';

const mocks = vi.hoisted(() => {
  const names = <T extends string>(...keys: T[]) => Object.fromEntries(keys.map((k) => [k, vi.fn()])) as Record<T, ReturnType<typeof vi.fn>>;
  return {
    requireActive: vi.fn(),
    flags: names('isEnabled', 'isEnabledOrThrow'),
    service: names('list', 'read', 'preview', 'payments', 'month', 'create', 'patch', 'changePlan', 'endCheck', 'end', 'removal', 'remove', 'changePayment', 'markPaid', 'setPaymentDay'),
    salaries: names('list', 'read', 'insurance', 'preview', 'create', 'change', 'end', 'remove'),
    groups: names('groups', 'departments', 'createGroup', 'createDepartment', 'changeGroup', 'changeDepartment', 'all'),
  };
});
vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({ ...(await importOriginal<typeof BillingServiceModule>()), billingService: { requireActive: mocks.requireActive } }));
vi.mock('../../../src/modules/feature-flags/feature-flags.service.js', () => ({ featureFlagService: mocks.flags }));
vi.mock('../../../src/modules/costs/expense-groups.service.js', async (importOriginal) => ({ ...(await importOriginal<object>()), expenseGroupsService: mocks.groups }));
vi.mock('../../../src/modules/costs/salary.service.js', () => ({ salaryService: mocks.salaries }));
vi.mock('../../../src/modules/costs/expense.service.js', async (importOriginal) => {
  const real = await importOriginal<{ expenseService: { requireEnabled: (id: string) => Promise<void> } }>();
  return { ...real, expenseService: { ...mocks.service, requireEnabled: (id: string) => real.expenseService.requireEnabled(id) } };
});

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const store = randomUUID();
const id = randomUUID();
const base = `/v1/stores/${store}/costs`;
const bearer = async (role: 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER' | 'ANALYST', storeId = store) => `Bearer ${await issueAccessToken(randomUUID(), [{ storeId, role: role as 'OWNER' }])}`;
const group = randomUUID();
const valid = { name: 'Team X', kind: 'EXPENSE', amount: 5000, groupId: group, departmentId: null, paidTo: null, notes: null, repeat: 'MONTHLY', payDay: 28, coversMonth: 'SAME', startDate: '2026-01-01', endDate: null, trackPayments: false };
const salary = { name: 'Mona', gross: 10_000, incomeTax: null, employeeInsurance: 1100, companyInsurance: 1875, departmentId: null, paidTo: null, fromMonth: '2026-03', lastMonth: null, pay: { payDay: 28, coversMonth: 'SAME' }, trackPayments: false };
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
const call = async (method: Method, path: string, body?: object, role: Parameters<typeof bearer>[0] = 'OWNER', headers: Record<string, string> = {}) => request(app)[method](`${base}${path}`).set('authorization', await bearer(role)).set(headers).send(body);

const READS: Array<[Method, string, object?]> = [['get', '/expenses'], ['get', `/expenses/${id}`], ['get', '/expenses/payments?status=LATE'], ['get', '/expenses/month?month=2026-01'], ['get', `/expenses/${id}/end?endDate=2026-03-01`], ['get', `/expenses/${id}/removal`], ['get', '/expense-groups'], ['get', '/expense-departments'], ['post', '/expenses/preview', valid], ['get', '/salaries?state=ACTIVE'], ['get', `/salaries/${id}`], ['get', '/salaries/insurance?wage=10000'], ['post', '/salaries/preview', salary]];
const WRITES: Array<[Method, string, object?]> = [
  ['post', '/expenses', valid], ['patch', `/expenses/${id}`, { name: 'x' }], ['delete', `/expenses/${id}`], ['post', `/expenses/${id}/changes`, { fromDate: '2026-04-16', amount: 6000 }], ['post', `/expenses/${id}/end`, { endDate: '2026-04-16' }],
  ['put', `/expenses/${id}/payments/2026-01-01`, { skipped: true }], ['post', `/expenses/${id}/payments/2026-01-01/paid`, { paidDate: null }],
  ['post', '/expense-groups', { name: 'x', category: 'OTHER' }], ['patch', `/expense-groups/${id}`, { archived: true }], ['post', '/expense-departments', { name: 'x' }], ['patch', `/expense-departments/${id}`, { name: 'y' }],
  ['post', '/salaries', salary], ['post', `/salaries/${id}/changes`, { fromMonth: '2026-04', gross: 12_000, incomeTax: 0, employeeInsurance: 1320, companyInsurance: 2250 }], ['post', `/salaries/${id}/end`, { lastMonth: '2026-05' }], ['delete', `/salaries/${id}`],
  ['post', `/fixed/${id}/payment-day`, { payDay: 5, groupId: group, departmentId: null, trackPayments: false }],
];

beforeEach(() => {
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  mocks.flags.isEnabled.mockResolvedValue(true);
  mocks.flags.isEnabledOrThrow.mockResolvedValue(true);
  for (const fn of [...Object.values(mocks.service), ...Object.values(mocks.salaries), ...Object.values(mocks.groups)]) fn.mockResolvedValue({});
  mocks.salaries.create.mockResolvedValue({ created: true, salary: { id } });
  mocks.service.create.mockResolvedValue({ created: true, expense: { id } });
});

describe('expense routes (AHM-324)', () => {
  it('need a session and hide other stores', async () => {
    expect((await request(app).get(`${base}/expenses`)).status).toBe(401);
    expect((await request(app).get(`${base}/expenses`).set('authorization', await bearer('OWNER', randomUUID()))).status).toBe(404);
  });

  it.each([...READS, ...WRITES])('%s %s answers 404 while the store flag is off', async (method, path, body) => {
    mocks.flags.isEnabledOrThrow.mockResolvedValue(false);
    const answer = await call(method, path, body);
    expect([answer.status, answer.body.error?.code ?? answer.body.code]).toEqual([404, 'EXPENSES_NOT_ENABLED']);
    for (const fn of [...Object.values(mocks.service), ...Object.values(mocks.salaries), ...Object.values(mocks.groups)]) expect(fn).not.toHaveBeenCalled();
  });

  it('a flag that cannot be read is an error, not "off"', async () => {
    mocks.flags.isEnabledOrThrow.mockRejectedValue(new Error('down'));
    expect((await call('get', '/expenses')).status).toBe(500);
  });

  it.each(READS)('%s %s is open to whoever may see money', async (method, path, body) => {
    expect((await call(method, path, body, 'MEMBER')).status).toBe(200);
  });

  it.each(WRITES)('%s %s needs the right to edit costs', async (method, path, body) => {
    expect((await call(method, path, body, 'MEMBER')).status).toBe(403);
    expect((await call(method, path, body)).status).toBeLessThan(300);
  });

  it('201 for a new expense, 200 for a repeated request', async () => {
    expect((await call('post', '/expenses', valid)).status).toBe(201);
    mocks.service.create.mockResolvedValue({ created: false, expense: { id } });
    expect(await call('post', '/expenses', { ...valid, clientRequestId: randomUUID() })).toMatchObject({ status: 200, body: { id } });
  });

  it.each([
    ['no group', { groupId: null }],
    ['a payment day on a weekly expense', { repeat: 'WEEKLY' }],
    ['no payment day on a monthly one', { payDay: null }],
    ['a yearly one for the month before', { repeat: 'YEARLY', coversMonth: 'BEFORE' }],
    ['an end before the start', { endDate: '2025-12-31' }],
    ['an end on a single payment', { repeat: 'ONCE', payDay: null, endDate: '2026-02-01' }],
    ['0', { amount: 0 }],
    ['more than a billion', { amount: 1_000_000_001 }],
    ['a date that does not exist', { startDate: '2026-02-30' }],
    ['an unknown field', { storeId: randomUUID() }],
  ])('refuses %s', async (_what, over) => {
    expect((await call('post', '/expenses', { ...valid, ...over })).status).toBe(400);
    expect((await call('post', '/expenses/preview', { ...valid, ...over })).status).toBe(400);
  });

  it('a payment list needs both days, at most 366 apart, or status LATE', async () => {
    const status = async (query: string) => (await call('get', `/expenses/payments?${query}`)).status;
    expect(await status('from=2026-01-01&to=2027-01-01')).toBe(200);
    expect(await status('status=LATE&from=2026-01-01&to=2026-01-31')).toBe(200);
    for (const query of ['', 'from=2026-01-01', 'status=PAID', 'status=LATE&to=2026-01-01', 'from=2026-01-01&to=2027-01-02', 'from=2026-02-01&to=2026-01-01', 'status=LATE&limit=101']) expect(await status(query), query).toBe(400);
  });

  it('one payment takes one change at a time', async () => {
    for (const body of [{}, { amount: 5, skipped: true }, { skipped: false }, { amount: -1 }]) expect((await call('put', `/expenses/${id}/payments/2026-01-01`, body)).status).toBe(400);
    expect((await call('post', `/expenses/${id}/payments/2026-01-01/paid`, { paidDate: null, amount: 5 })).status).toBe(400);
  });

  it('demo data is read only: only the preview passes', async () => {
    const demo = { 'x-metrico-data-mode': 'demo' };
    for (const [method, path, body] of WRITES) expect((await call(method, path, body, 'OWNER', demo)).body.error?.code ?? '', path).toMatch(/DEMO_READ_ONLY/);
    expect(JSON.stringify((await call('post', '/expenses/preview', valid, 'OWNER', demo)).body)).not.toContain('DEMO_READ_ONLY');
  });
});
