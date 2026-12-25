import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { ExpenseGroupsService, starterGroupId } from '../../../src/modules/costs/expense-groups.service.js';
import { ExpenseReadService } from '../../../src/modules/costs/expense-read.service.js';
import type { ExpenseCreateInput } from '../../../src/modules/costs/expense.schema.js';
import { ExpenseService } from '../../../src/modules/costs/expense.service.js';
import { OperatingCostService } from '../../../src/modules/costs/operating-cost.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = () => new Date('2026-03-10T10:00:00Z');
const noRate = async () => ({ unavailable: 'NO_RATE' });
const reader = new ExpenseReadService(undefined, undefined, () => noRate, NOW);
const costs = new OperatingCostService(undefined, NOW, noRate, reader);
const labels = new ExpenseGroupsService(undefined, NOW);
const service = new ExpenseService(undefined, reader, labels, costs, NOW);

async function createStore(enabled = true) {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Exp', myshopifyDomain: `exp-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  if (enabled) await prisma.storeFeatureFlag.create({ data: { storeId: store.id, key: 'expenses', enabled: true } });
  return store.id;
}
const input = (storeId: string, over: Partial<ExpenseCreateInput> = {}): ExpenseCreateInput => ({ name: 'Team X', kind: 'EXPENSE', amount: 5000, groupId: starterGroupId(storeId, 'SALARIES'), departmentId: null, paidTo: null, notes: null, repeat: 'MONTHLY', payDay: 28, coversMonth: 'SAME', startDate: '2026-01-01', endDate: null, trackPayments: false, ...over });
const add = async (storeId: string, over: Partial<ExpenseCreateInput> = {}) => (await service.create(storeId, 'u', input(storeId, over))).expense;
const fixedIn = async (storeId: string, from: string, to: string) => (await costs.operating(storeId, { from, to, days: 1 })).totals.fixed;
const TABLES = ['ExpenseGroup', 'ExpenseDepartment', 'Expense', 'ExpenseVersion', 'ExpensePayment'];

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.fixedCost.deleteMany({ where: { storeId } });
    await prisma.store.deleteMany({ where: { id: storeId } });
  }
});

describeDatabase('Expenses with a real database (AHM-324)', () => {
  it('has row-level security on every table and nothing granted to the browser roles', async () => {
    const rows = await prisma.$queryRaw<Array<{ relname: string; relrowsecurity: boolean }>>`SELECT relname, relrowsecurity FROM pg_class WHERE relname = ANY(${TABLES}) AND relkind = 'r'`;
    expect(rows).toHaveLength(TABLES.length);
    expect(rows.every((r) => r.relrowsecurity)).toBe(true);
    const grants = await prisma.$queryRaw<unknown[]>`SELECT 1 FROM information_schema.role_table_grants WHERE table_name = ANY(${TABLES}) AND grantee IN ('anon', 'authenticated')`;
    expect(grants).toEqual([]);
  });

  it('keeps a plan, its changes and one payment, and reads them back in profit', async () => {
    const storeId = await createStore();
    const { id } = await add(storeId, { trackPayments: true });
    await service.changePlan(storeId, 'u', id, { fromDate: '2026-04-01', amount: 6000 });
    await service.changePlan(storeId, 'u', id, { fromDate: '2026-04-02', amount: 6500 });
    expect((await service.read(storeId, id)).versions.map((v) => [v.version, v.amount])).toEqual([[1, 5000], [2, 6500]]);
    await service.markPaid(storeId, 'u', id, '2026-03-01', { paidDate: '2026-03-09', amount: 5200 });
    expect(await fixedIn(storeId, '2026-03-01', '2026-03-31')).toBe(5200);
    await service.markPaid(storeId, 'u', id, '2026-03-01', { paidDate: null });
    expect(await prisma.expensePayment.count({ where: { storeId } })).toBe(0);
    expect(await fixedIn(storeId, '2026-03-01', '2026-04-30')).toBe(11_500);
  });

  it('another store sees and changes nothing of it, and rows of two stores cannot be joined', async () => {
    const [a, b] = [await createStore(), await createStore()];
    const { id } = await add(a);
    await expect(service.read(b, id)).rejects.toMatchObject({ code: 'EXPENSE_NOT_FOUND' });
    await expect(service.patch(b, 'u', id, { name: 'x' })).rejects.toMatchObject({ code: 'EXPENSE_NOT_FOUND' });
    await expect(service.remove(b, 'u', id)).rejects.toMatchObject({ code: 'EXPENSE_NOT_FOUND' });
    await expect(add(b, { groupId: starterGroupId(a, 'SALARIES') })).rejects.toMatchObject({ code: 'EXPENSE_GROUP_NOT_FOUND' });
    expect((await service.list(b, { page: 1, limit: 50 })).items).toEqual([]);
    expect(await fixedIn(b, '2026-03-01', '2026-03-31')).toBe(0);
    await expect(prisma.expensePayment.create({ data: { storeId: b, expenseId: id, periodStart: '2026-03-01', skipped: true } })).rejects.toThrow();
    await expect(prisma.expenseVersion.create({ data: { storeId: a, expenseId: id, version: 9, fromDate: '2026-09-01', fromPeriodStart: '2026-09-01', amount: 1, currencyCode: 'EGP', groupId: (await labels.createGroup(b, { name: 'B only', category: 'OTHER' })).id } })).rejects.toThrow();
  });

  it('two creates of one request at once make one expense', async () => {
    const storeId = await createStore();
    const clientRequestId = randomUUID();
    const results = await Promise.all([1, 2, 3].map(() => service.create(storeId, 'u', input(storeId, { clientRequestId }))));
    expect(new Set(results.map((r) => r.expense.id)).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(await prisma.expenseGroup.count({ where: { storeId } })).toBe(1);
  });

  it('an old cost gets one payment day, also when it is asked twice at once, and again after it was removed', async () => {
    const storeId = await createStore();
    const { costKey } = await costs.createFixed(storeId, 'u', { name: 'Rent', category: 'OPERATIONS', amount: 9300, startMonth: '2026-01' });
    const before = await fixedIn(storeId, '2026-01-01', '2026-06-30');
    const day = { payDay: 20, groupId: starterGroupId(storeId, 'RENT'), departmentId: null, trackPayments: true };
    const results = await Promise.allSettled([service.setPaymentDay(storeId, 'u', costKey, day), service.setPaymentDay(storeId, 'u', costKey, day)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await fixedIn(storeId, '2026-01-01', '2026-06-30')).toBe(before);
    const row = await prisma.expense.findFirstOrThrow({ where: { storeId } });
    // The database holds it too.
    await expect(prisma.expense.create({ data: { storeId, kind: 'EXPENSE', repeat: 'MONTHLY', name: 'x', startDate: '2026-03-01', replacesFixedCostKey: costKey, replacesFromMonth: '2026-03' } })).rejects.toThrow();
    await service.remove(storeId, 'u', row.id);
    expect(await service.setPaymentDay(storeId, 'u', costKey, day)).toMatchObject({ name: 'Rent' });
  });

  it('an old cost that is ended and turned into an expense at once ends up as one of the two', async () => {
    const storeId = await createStore();
    const { costKey } = await costs.createFixed(storeId, 'u', { name: 'Rent', category: 'OPERATIONS', amount: 9300, startMonth: '2026-01' });
    const day = { payDay: 20, groupId: starterGroupId(storeId, 'RENT'), departmentId: null, trackPayments: false };
    const [ended, moved] = await Promise.allSettled([costs.endFixed(storeId, costKey, '2026-05'), service.setPaymentDay(storeId, 'u', costKey, day)]);
    const april = await fixedIn(storeId, '2026-04-01', '2026-04-30');
    const june = await fixedIn(storeId, '2026-06-01', '2026-06-30');
    expect(april).toBe(9300);
    // Ended counts nothing in June, whoever came first. Only when the end was refused does it go on.
    expect(june).toBe(ended.status === 'fulfilled' ? 0 : 9300);
    expect([ended.status, moved.status]).toContain('fulfilled');
  });

  it('a new payment day that moves planned changes is stored whole, with the dates the changes were made', async () => {
    const storeId = await createStore();
    const { id } = await add(storeId, { payDay: 5 });
    await service.changePlan(storeId, 'u', id, { fromDate: '2026-05-16', amount: 6000 });
    await service.changePlan(storeId, 'u', id, { fromDate: '2026-06-16', amount: 7000 });
    const made = new Map((await prisma.expenseVersion.findMany({ where: { storeId } })).map((v) => [v.version, v.createdAt.getTime()]));
    await service.changePlan(storeId, 'u', id, { fromDate: '2026-04-01', payDay: 28 });
    const rows = await prisma.expenseVersion.findMany({ where: { storeId }, orderBy: { fromPeriodStart: 'asc' } });
    expect(rows.map((v) => [v.fromPeriodStart, Number(v.amount), v.payDay])).toEqual([['2026-01-01', 5000, 5], ['2026-04-01', 5000, 28], ['2026-05-01', 6000, 28], ['2026-06-01', 7000, 28]]);
    for (const row of rows) if (made.has(row.version)) expect(row.createdAt.getTime()).toBe(made.get(row.version));
  });

  it('the database refuses what the API refuses', async () => {
    const storeId = await createStore();
    const base = { storeId, kind: 'EXPENSE' as const, repeat: 'MONTHLY' as const, name: 'x', startDate: '2026-03-01' };
    await expect(prisma.expense.create({ data: { ...base, repeat: 'YEARLY', coversMonth: 'BEFORE' } })).rejects.toThrow();
    await expect(prisma.expense.create({ data: { ...base, endDate: '2026-02-28' } })).rejects.toThrow();
    await expect(prisma.expense.create({ data: { ...base, replacesFixedCostKey: randomUUID() } })).rejects.toThrow();
    await expect(prisma.expenseGroup.create({ data: { storeId, name: 'x', nameKey: 'x', category: 'COGS' } })).rejects.toThrow();
    const expense = await prisma.expense.create({ data: base });
    const version = { storeId, expenseId: expense.id, version: 1, fromDate: '2026-03-01', fromPeriodStart: '2026-03-01', currencyCode: 'EGP' };
    await expect(prisma.expenseVersion.create({ data: { ...version, amount: 0 } })).rejects.toThrow();
    await expect(prisma.expenseVersion.create({ data: { ...version, amount: 1, payDay: 32 } })).rejects.toThrow();
    const payment = { storeId, expenseId: expense.id, periodStart: '2026-03-01' };
    await expect(prisma.expensePayment.create({ data: { ...payment, paidDate: '2026-03-02' } })).rejects.toThrow();
    await expect(prisma.expensePayment.create({ data: { ...payment, skipped: true, paidDate: '2026-03-02', paidAmount: 1 } })).rejects.toThrow();
  });

  it('a store with groups and departments in use can be deleted, and nothing stays', async () => {
    const storeId = await createStore();
    const department = await labels.createDepartment(storeId, 'X');
    const { id } = await add(storeId, { departmentId: department.id });
    await service.changePayment(storeId, 'u', id, '2026-03-01', { skipped: true });
    // A group in use cannot be deleted by itself.
    await expect(prisma.expenseGroup.deleteMany({ where: { storeId } })).rejects.toThrow();
    await prisma.store.delete({ where: { id: storeId } });
    const left = await Promise.all([prisma.expense.count({ where: { storeId } }), prisma.expenseVersion.count({ where: { storeId } }), prisma.expensePayment.count({ where: { storeId } }), prisma.expenseGroup.count({ where: { storeId } }), prisma.expenseDepartment.count({ where: { storeId } })]);
    expect(left).toEqual([0, 0, 0, 0, 0]);
  });

  it('with the flag off nothing of it counts, and switched on again it is all there', async () => {
    const storeId = await createStore();
    await add(storeId);
    expect(await fixedIn(storeId, '2026-03-01', '2026-03-31')).toBe(5000);
    await prisma.storeFeatureFlag.updateMany({ where: { storeId, key: 'expenses' }, data: { enabled: false } });
    const off = await costs.operating(storeId, { from: '2026-03-01', to: '2026-03-31', days: 1 });
    expect([off.totals.fixed, 'expenses' in off]).toEqual([0, false]);
    await expect(service.requireEnabled(storeId)).rejects.toMatchObject({ statusCode: 404, code: 'EXPENSES_NOT_ENABLED' });
    await prisma.storeFeatureFlag.updateMany({ where: { storeId, key: 'expenses' }, data: { enabled: true } });
    expect(await fixedIn(storeId, '2026-03-01', '2026-03-31')).toBe(5000);
  });

  it('only late payments of expenses marked by hand are found, and the cash read has each payment once', async () => {
    const storeId = await createStore();
    await add(storeId, { payDay: 5 });
    await add(storeId, { name: 'Bill', repeat: 'ONCE', payDay: null, startDate: '2026-02-20', trackPayments: true });
    expect((await service.payments(storeId, { status: 'LATE', page: 1, limit: 50 })).items.map((p) => p.name)).toEqual(['Bill']);
    const { payments } = await costs.cashCosts(storeId, { from: '2026-03-10', to: '2026-04-11', balanceDate: '2026-03-01' });
    expect(payments!.due.map((p) => [p.name, p.dueDate, p.status])).toEqual([['Bill', '2026-02-20', 'LATE'], ['Team X', '2026-04-05', 'UPCOMING']]);
    expect(payments!.since).toEqual({ amount: 5000, payments: 1 });
  });
});
