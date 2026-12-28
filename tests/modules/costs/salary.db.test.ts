import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { ExpenseGroupsService } from '../../../src/modules/costs/expense-groups.service.js';
import { ExpenseReadService } from '../../../src/modules/costs/expense-read.service.js';
import { ExpenseService } from '../../../src/modules/costs/expense.service.js';
import { OperatingCostService } from '../../../src/modules/costs/operating-cost.service.js';
import { salaryCreateSchema } from '../../../src/modules/costs/salary.js';
import { SalaryService } from '../../../src/modules/costs/salary.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = () => new Date('2026-03-10T10:00:00Z');
const noRate = async () => ({ unavailable: 'NO_RATE' });
const reader = new ExpenseReadService(undefined, undefined, () => noRate, NOW);
const costs = new OperatingCostService(undefined, NOW, noRate, reader);
const expenses = new ExpenseService(undefined, reader, new ExpenseGroupsService(undefined, NOW), costs, NOW);
const service = new SalaryService(undefined, expenses, reader);

async function createStore() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Pay', myshopifyDomain: `pay-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  await prisma.storeFeatureFlag.create({ data: { storeId: store.id, key: 'expenses', enabled: true } });
  return store.id;
}
const input = (over: object = {}) => salaryCreateSchema.parse({ name: 'Mona', gross: 10_000, incomeTax: 400, employeeInsurance: 1100, companyInsurance: 1875, departmentId: null, paidTo: null, fromMonth: '2026-02', lastMonth: null, pay: { payDay: 28, coversMonth: 'SAME' }, trackPayments: false, ...over });
const costOf = async (storeId: string, month: string, last: number) => (await costs.operating(storeId, { from: `${month}-01`, to: `${month}-${last}`, days: 1 })).totals.fixed;
const dates = async (storeId: string, from: string, to: string) => (await expenses.payments(storeId, { from, to, page: 1, limit: 100 })).items.map((p) => [p.date, p.name, p.planned.amount, p.covers!.from]);

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) await prisma.store.deleteMany({ where: { id: storeId } });
});

describeDatabase('salaries with a real database', () => {
  it('makes four expenses, each on its own day, that cost the month that was worked', async () => {
    const storeId = await createStore();
    const preview = await service.preview(storeId, input());
    expect(preview).toMatchObject({ pay: 8500, total: 11_875, notEntered: [] });
    expect(preview.parts.map((p) => [p.part, p.amount, p.payments[0]!.date])).toEqual([['PAY', 8500, '2026-03-28'], ['INCOME_TAX', 400, '2026-03-15'], ['EMPLOYEE_INSURANCE', 1100, '2026-03-15'], ['COMPANY_INSURANCE', 1875, '2026-03-15']]);
    expect(await prisma.expense.count({ where: { storeId } })).toBe(0);

    const request = { ...input(), clientRequestId: randomUUID() };
    const { created, salary } = await service.create(storeId, 'u', request);
    expect(created).toBe(true);
    expect(salary).toMatchObject({ name: 'Mona', state: 'ACTIVE', fromMonth: '2026-02', lastMonth: null, gross: 10_000, total: 11_875, pay: { amount: 8500, payDay: 28 }, incomeTax: { amount: 400, coversMonth: 'BEFORE', fromMonth: '2026-02' }, employeeInsurance: { amount: 1100 }, companyInsurance: { amount: 1875 }, canRemove: true });
    expect(await service.create(storeId, 'u', request)).toMatchObject({ created: false, salary: { id: salary.id } });
    expect(await prisma.expense.count({ where: { storeId } })).toBe(4);

    expect([await costOf(storeId, '2026-01', 31), await costOf(storeId, '2026-02', 28), await costOf(storeId, '2026-03', 31)]).toEqual([0, 11_875, 11_875]);
    expect(await dates(storeId, '2026-02-01', '2026-03-31')).toEqual([
      ['2026-02-28', 'Mona', 8500, '2026-02-01'],
      ['2026-03-15', 'Mona, income tax', 400, '2026-02-01'], ['2026-03-15', 'Mona, insurance (company)', 1875, '2026-02-01'], ['2026-03-15', 'Mona, insurance (employee)', 1100, '2026-02-01'],
      ['2026-03-28', 'Mona', 8500, '2026-03-01'],
    ]);
    // The list of expenses can put them together again, and nothing asks for their VAT.
    expect((await expenses.list(storeId, { page: 1, limit: 50 })).items.every((e) => e.salaryId === salary.id && e.salaryPart !== null && e.vatPercent === 0 && e.groupName === 'Salaries')).toBe(true);
  });

  it('gives a raise to every part from one month, adds a part that is new and ends one that falls away', async () => {
    const storeId = await createStore();
    const { salary } = await service.create(storeId, 'u', input({ incomeTax: null }));
    expect(salary).toMatchObject({ incomeTax: null, none: [], gross: 10_000, pay: { amount: 8900 }, notes: null });
    // What there is to say about a salary is on its pay alone, and stays through a raise.
    await expenses.patch(storeId, 'u', salary.pay.expenseId, { notes: 'Two days a week from home' });
    await expect(service.change(storeId, 'u', salary.id, { fromMonth: '2026-02', gross: 1, incomeTax: 0, employeeInsurance: 0, companyInsurance: 0 })).rejects.toMatchObject({ code: 'EXPENSE_CHANGE_IN_PAST' });
    await service.change(storeId, 'u', salary.id, { fromMonth: '2026-04', gross: 12_000, incomeTax: 600, employeeInsurance: 1320, companyInsurance: null });
    expect((await service.read(storeId, salary.id)).notes).toBe('Two days a week from home');
    expect((await expenses.list(storeId, { page: 1, limit: 50 })).items.filter((e) => e.notes !== null)).toHaveLength(1);
    expect([await costOf(storeId, '2026-03', 31), await costOf(storeId, '2026-04', 30), await costOf(storeId, '2026-05', 31)]).toEqual([11_875, 12_000, 12_000]);
    expect(await dates(storeId, '2026-04-01', '2026-05-20')).toEqual([
      ['2026-04-15', 'Mona, insurance (company)', 1875, '2026-03-01'], ['2026-04-15', 'Mona, insurance (employee)', 1100, '2026-03-01'],
      ['2026-04-28', 'Mona', 10_080, '2026-04-01'],
      ['2026-05-15', 'Mona, income tax', 600, '2026-04-01'], ['2026-05-15', 'Mona, insurance (employee)', 1320, '2026-04-01'],
    ]);

    // None is an answer, and it is kept apart from not known. A part that still runs is shown until it ends.
    expect((await service.create(storeId, 'u', input({ name: 'Ali', incomeTax: 0, companyInsurance: null }))).salary).toMatchObject({ incomeTax: null, companyInsurance: null, none: ['INCOME_TAX'] });
    const ali = (await service.list(storeId)).items.find((s) => s.name === 'Ali')!;
    expect((await service.change(storeId, 'u', ali.id, { fromMonth: '2026-05', gross: 10_000, incomeTax: null, employeeInsurance: 0, companyInsurance: 0 }))).toMatchObject({ employeeInsurance: { amount: 1100 }, none: ['COMPANY_INSURANCE'] });
    await service.remove(storeId, 'u', ali.id);

    // The end leaves the part that fell away as it was.
    const ended = await service.end(storeId, 'u', salary.id, '2026-05');
    expect(ended).toMatchObject({ state: 'ACTIVE', lastMonth: '2026-05' });
    expect([await costOf(storeId, '2026-04', 30), await costOf(storeId, '2026-05', 31), await costOf(storeId, '2026-06', 30)]).toEqual([12_000, 12_000, 0]);
    expect((await dates(storeId, '2026-06-01', '2026-07-31')).map((d) => d[1])).toEqual(['Mona, income tax', 'Mona, insurance (employee)']);
    await expect(service.change(storeId, 'u', salary.id, { fromMonth: '2026-04', gross: 1, incomeTax: 0, employeeInsurance: 0, companyInsurance: 0 })).rejects.toMatchObject({ code: 'SALARY_ENDED' });
    // An earlier last month takes out the tax, which had not begun.
    await service.end(storeId, 'u', salary.id, '2026-03');
    expect([await costOf(storeId, '2026-03', 31), await costOf(storeId, '2026-04', 30)]).toEqual([11_875, 0]);
  });

  it('writes all parts or none, and never those of another store', async () => {
    const [storeId, other] = [await createStore(), await createStore()];
    const { salary } = await service.create(storeId, 'u', input({ trackPayments: true, fromMonth: '2026-03' }));
    const tax = await prisma.expense.findFirstOrThrow({ where: { storeId, salaryPart: 'INCOME_TAX' } });
    await expenses.markPaid(storeId, 'u', tax.id, '2026-03-01', { paidDate: '2026-03-09' });
    const raise = { fromMonth: '2026-03', gross: 20_000, incomeTax: 900, employeeInsurance: 1100, companyInsurance: 1875 };
    await expect(service.change(storeId, 'u', salary.id, raise)).rejects.toMatchObject({ code: 'EXPENSE_PAYMENT_PAID' });
    await expect(service.remove(storeId, 'u', salary.id)).rejects.toMatchObject({ code: 'EXPENSE_PAYMENT_PAID' });
    expect(await service.read(storeId, salary.id)).toMatchObject({ gross: 10_000, canRemove: false });
    for (const act of [() => service.read(other, salary.id), () => service.change(other, 'u', salary.id, raise), () => service.end(other, 'u', salary.id, '2026-05'), () => service.remove(other, 'u', salary.id)]) await expect(act()).rejects.toMatchObject({ code: 'SALARY_NOT_FOUND' });
    await expect(service.create(storeId, 'u', input({ incomeTax: 9000 }))).rejects.toMatchObject({ code: 'SALARY_NOTHING_LEFT' });
    await expect(service.create(storeId, 'u', input({ incomeTax: 1.005 }))).rejects.toMatchObject({ code: 'EXPENSE_AMOUNT_DECIMALS' });

    await expenses.markPaid(storeId, 'u', tax.id, '2026-03-01', { paidDate: null });
    expect(await service.remove(storeId, 'u', salary.id)).toEqual({ id: salary.id, removed: true });
    expect((await service.list(storeId)).items).toEqual([]);
    expect(await costOf(storeId, '2026-03', 31)).toBe(0);
  });
});
