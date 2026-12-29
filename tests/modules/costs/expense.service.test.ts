import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { ExpenseGroupsService, starterGroupId } from '../../../src/modules/costs/expense-groups.service.js';
import { ExpenseReadService } from '../../../src/modules/costs/expense-read.service.js';
import type { ExpenseCreateInput } from '../../../src/modules/costs/expense.schema.js';
import { ExpenseService } from '../../../src/modules/costs/expense.service.js';
import type { DepartmentRow, ExpenseChange, ExpenseRow, GroupRow, NewExpense } from '../../../src/modules/costs/expense.repository.js';
import type { PlanVersion, StoredPayment } from '../../../src/modules/costs/expense-schedule.js';
import { OperatingCostService } from '../../../src/modules/costs/operating-cost.service.js';
import { convert, costRepository, OLD_FIXED, STORE, NO_LOSSES } from './existing-costs.fixture.js';

const SALARIES = starterGroupId(STORE, 'SALARIES');
const input = (over: Partial<ExpenseCreateInput> = {}): ExpenseCreateInput => {
  const repeat = over.repeat ?? 'MONTHLY';
  return { name: 'Team X', kind: 'EXPENSE', amount: 5000, groupId: SALARIES, departmentId: null, paidTo: null, notes: null, repeat, payDay: ['MONTHLY', 'QUARTERLY', 'YEARLY'].includes(repeat) ? 28 : null, coversMonth: 'SAME', startDate: '2026-01-01', endDate: null, trackPayments: false, ...over };
};

/** The real services over records in memory. `day` moves the clock. */
function setup(today = '2026-03-10', sources = { ads: false, courier: false, paymentFees: false, stock: false, packaging: false }) {
  const state = { today, getsVatBack: null as boolean | null, rows: [] as ExpenseRow[], groups: [] as GroupRow[], departments: [{ id: 'd-x', name: 'X', nameKey: 'x', archivedAt: null }] as DepartmentRow[] };
  const now = () => new Date(`${state.today}T10:00:00Z`);
  const live = () => state.rows.filter((r) => r.voidedAt === null);
  const saveStarter = (starter: GroupRow | null) => void (starter && !state.groups.some((g) => g.id === starter.id) && state.groups.push(starter));
  const save = <T extends { id: string }>(list: T[], row: T) => (list.splice(0, list.length, ...list.filter((r) => r.id !== row.id), row), row);
  const repository = {
    storeInfo: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo', getsVatBack: state.getsVatBack }),
    between: async (_s: string, by: string, before: string, id?: string) => live().filter((r) => r.startDate <= by && (r.endDate === null || r.endDate >= before) && (!id || r.id === id)),
    forCash: async () => live(),
    tracked: async (_s: string, id?: string) => live().filter((r) => r.trackPaymentsFrom !== null && (!id || r.id === id)),
    movedCosts: async () => new Map(live().flatMap((r) => (r.replacesFixedCostKey ? [[r.replacesFixedCostKey, r.replacesFromMonth!] as const] : []))),
    find: async (_s: string, id: string) => state.rows.find((r) => r.id === id) ?? null,
    list: async (_s: string, day: string, f: { state?: string; matches?: (v: readonly PlanVersion[]) => boolean }, page: { skip: number; take: number }) => {
      const rows = state.rows.filter((r) => (f.state === 'REMOVED') === (r.voidedAt !== null) && (f.state !== 'ACTIVE' || r.endDate === null || r.endDate >= day) && (f.state !== 'ENDED' || (r.endDate !== null && r.endDate < day)) && (!f.matches || f.matches(r.versions)));
      return { total: rows.length, rows: rows.slice(page.skip, page.skip + page.take) };
    },
    activeNames: async () => live().map(({ id, name }) => ({ id, name })),
    countedElsewhere: async () => sources,
    groups: async () => state.groups,
    departments: async () => state.departments,
    inUse: async () => ({ groups: new Set(live().flatMap((r) => r.versions.map((v) => v.groupId!))), departments: new Set<string>() }),
    saveGroup: async (_s: string, decide: (rows: GroupRow[]) => GroupRow) => save(state.groups, decide(state.groups)),
    saveDepartment: async (_s: string, decide: (rows: DepartmentRow[]) => DepartmentRow) => save(state.departments, decide(state.departments)),
    create: async (_s: string, n: NewExpense, _day: string, starter: GroupRow | null) => {
      const existing = n.clientRequestId && state.rows.find((r) => r.clientRequestId === n.clientRequestId);
      if (existing) return { status: 'EXISTING', row: existing };
      if (n.replacesFixedCostKey && live().some((r) => r.replacesFixedCostKey === n.replacesFixedCostKey)) return { status: 'ALREADY_REPLACED' };
      saveStarter(starter);
      const row: ExpenseRow = { ...n, id: randomUUID(), payments: [], voidedAt: null, createdAt: now(), versionDates: [] };
      state.rows.push(row);
      return { status: 'CREATED', row };
    },
    change: async (_s: string, id: string, _u: string | null, decide: (row: ExpenseRow) => ExpenseChange, starter: GroupRow | null) => {
      const row = state.rows.find((r) => r.id === id);
      if (!row) return null;
      const next = decide(row);
      if (next.versions) saveStarter(starter);
      const payments: StoredPayment[] = next.payment ? [...row.payments.filter((p) => p.periodStart !== next.payment!.periodStart), ...(next.payment.plannedAmount !== null || next.payment.skipped || next.payment.paidDate ? [next.payment] : [])] : [...row.payments];
      Object.assign(row, next.header, next.versions ? { versions: next.versions } : {}, { payments });
      return row;
    },
  } as never;
  const reader = new ExpenseReadService(repository, { isEnabledOrThrow: async () => true }, () => convert, now);
  const old = { ...costRepository(), fixedHeads: async () => [...new Map(OLD_FIXED.map((r) => [r.costKey, r])).values()], fixedHistory: async (_s: string, key: string) => OLD_FIXED.filter((r) => r.costKey === key) };
  const costs = new OperatingCostService(old as never, now, convert, reader, NO_LOSSES);
  const labels = new ExpenseGroupsService(repository, now);
  const service = new ExpenseService(repository, reader, labels, costs, now);
  const add = async (over: Partial<ExpenseCreateInput> = {}) => (await service.create(STORE, 'u', input(over))).expense;
  const fixedIn = async (from: string, to: string) => (await costs.operating(STORE, { from, to, days: 1 })).totals.fixed;
  const list = (query: object = {}) => service.list(STORE, { page: 1, limit: 50, ...query });
  const payments = (query: object) => service.payments(STORE, { page: 1, limit: 50, ...query });
  return { state, service, labels, costs, add, fixedIn, list, payments };
}
const code = (c: string, statusCode?: number) => expect.objectContaining({ code: c, ...(statusCode ? { statusCode } : {}) });

describe('creating and previewing', () => {
  it('answers the contract’s fields', async () => {
    const t = setup();
    const answer = await t.add({ departmentId: 'd-x', paidTo: 'Sara', notes: 'n' });
    expect(answer).toEqual({
      id: expect.any(String), name: 'Team X', kind: 'EXPENSE', amount: 5000, currencyCode: 'EGP', groupId: SALARIES, departmentId: 'd-x', paidTo: 'Sara', notes: 'n', vatPercent: null, vatOnTop: false, repeat: 'MONTHLY', payDay: 28, coversMonth: 'SAME', startDate: '2026-01-01', endDate: null, trackPayments: false,
      category: 'OPERATIONS', groupName: 'Salaries', departmentName: 'X', state: 'ACTIVE', nextChange: null, canRemove: true, lastPayment: null, hints: [],
      nextPayment: { expenseId: answer.id, name: 'Team X', kind: 'EXPENSE', periodStart: '2026-03-01', date: '2026-03-28', covers: { from: '2026-03-01', to: '2026-03-31' }, planned: { amount: 5000, currency: 'EGP', storeAmount: 5000, reason: null }, paid: null, toPay: { amount: 5000, currency: 'EGP', storeAmount: 5000, reason: null }, paidAssumed: false, changed: false, status: 'UPCOMING' },
    });
    expect(t.state.groups.map((g) => g.starterKey)).toEqual(['SALARIES']);
  });

  it('VAT the business gets back is no cost in profit, VAT it does not get back is one; payments stay as entered', async () => {
    const t = setup();
    const past = async (over: Record<string, unknown>) => (await t.service.preview(STORE, input({ amount: 1140, ...over }))).pastMonths.amount;
    const inside = { vatPercent: 14 };
    // January and February are over: 2 × 1,140, or 2 × 1,000 without the VAT.
    for (const [answer, amount] of [[null, 2280], [false, 2280], [true, 2000]] as const) {
      t.state.getsVatBack = answer;
      expect(await past(inside)).toBe(amount);
    }
    // On top of 1,140: 159.60 more a month, a cost only for who does not get it back.
    for (const [answer, amount] of [[null, 2280], [true, 2280], [false, 2599.2]] as const) {
      t.state.getsVatBack = answer;
      expect(await past({ vatPercent: 14, vatOnTop: true })).toBe(amount);
      // Not said, or no VAT: nothing to take off or add.
      expect(await past({})).toBe(2280);
      expect(await past({ vatPercent: 0, vatOnTop: true })).toBe(2280);
    }
    t.state.getsVatBack = true;
    // 100 at 14% holds 12.28, so 87.72 is the cost and the two add up to what was paid.
    expect(await past({ ...inside, amount: 100 })).toBe(175.44);
    expect((await t.service.preview(STORE, input({ amount: 1140, ...inside }))).payments[0]!.planned.storeAmount).toBe(1140);
    // Removing it says what really leaves the profit of the months before.
    const { id } = await t.add({ amount: 1140, ...inside, trackPayments: true });
    expect(await t.service.removal(STORE, id)).toMatchObject({ pastMonths: [{ month: '2026-01', amount: 1000 }, { month: '2026-02', amount: 1000 }] });
  });

  it('payments are what leaves the bank: VAT on top is in them, whatever the store gets back', async () => {
    for (const answer of [null, true, false]) {
      const t = setup();
      t.state.getsVatBack = answer;
      const { id } = await t.add({ amount: 1000, repeat: 'ONCE', payDay: null, startDate: '2026-01-20', trackPayments: true, vatPercent: 14, vatOnTop: true });
      const january = async () => (await t.payments({ from: '2026-01-01', to: '2026-01-31' })).items[0]!;
      expect(await january()).toMatchObject({ planned: { amount: 1000 }, toPay: { amount: 1140, storeAmount: 1140 }, status: 'LATE' });
      expect((await t.service.month(STORE, '2026-01')).expenses).toMatchObject({ total: 1140, stillToPay: 1140, paid: 0 });
      // The paid amount is typed as the expense is: without the VAT on top.
      await t.service.markPaid(STORE, 'u', id, (await january()).periodStart, { paidDate: '2026-02-01', amount: 900 });
      expect(await january()).toMatchObject({ planned: { amount: 1000 }, paid: { amount: 900 }, toPay: { amount: 1026 } });
      expect((await t.service.month(STORE, '2026-01')).expenses).toMatchObject({ total: 1026, stillToPay: 0, paid: 1026 });
    }
    const t = setup();
    await t.add({ amount: 1140, vatPercent: 14 });
    expect((await t.payments({ from: '2026-01-01', to: '2026-01-31' })).items[0]).toMatchObject({ planned: { amount: 1140 }, toPay: { amount: 1140 } });
  });

  it('a repeated request gives the first expense', async () => {
    const t = setup();
    const clientRequestId = randomUUID();
    const first = await t.service.create(STORE, null, input({ clientRequestId }));
    const second = await t.service.create(STORE, null, input({ clientRequestId, amount: 9 }));
    expect([first.created, second.created, second.expense.id]).toEqual([true, false, first.expense.id]);
  });

  it('the preview shows the next six payments and what it changes in past months, and saves nothing', async () => {
    const t = setup();
    const preview = await t.service.preview(STORE, input());
    expect(preview.payments.map((p) => p.date)).toEqual(['2026-03-28', '2026-04-28', '2026-05-28', '2026-06-28', '2026-07-28', '2026-08-28']);
    expect(preview).toMatchObject({ lastPayment: null, pastMonths: { count: 2, amount: 10_000 }, hints: [] });
    expect([t.state.rows, t.state.groups]).toEqual([[], []]);
  });

  it('case 19: a salary for December, entered on 10 January', async () => {
    const t = setup('2026-01-10');
    const preview = await t.service.preview(STORE, input({ coversMonth: 'BEFORE', payDay: 1 }));
    expect(preview.pastMonths).toEqual({ count: 1, amount: 5000 });
    expect(preview.payments[0]).toMatchObject({ date: '2026-02-01', covers: { from: '2026-01-01', to: '2026-01-31' } });
  });

  it('an amount without a rate is null with a reason, also over past months', async () => {
    const t = setup();
    const preview = await t.service.preview(STORE, input({ currencyCode: 'EUR' }));
    expect(preview.payments[0]!.planned).toEqual({ amount: 5000, currency: 'EUR', storeAmount: null, reason: 'NO_FX_RATE:EUR->EGP' });
    expect(preview.pastMonths).toEqual({ count: 2, amount: null });
    expect((await t.service.preview(STORE, input({ currencyCode: 'USD', amount: 10 }))).payments[0]!.planned).toEqual({ amount: 10, currency: 'USD', storeAmount: 502.5, reason: null });
  });

  it('refuses a group that is unknown or archived, and more decimals than the currency has', async () => {
    const t = setup();
    await expect(t.add({ groupId: randomUUID() })).rejects.toEqual(code('EXPENSE_GROUP_NOT_FOUND', 404));
    await t.labels.changeGroup(STORE, SALARIES, { archived: true });
    await expect(t.add()).rejects.toEqual(code('EXPENSE_GROUP_ARCHIVED', 409));
    await expect(t.add({ groupId: starterGroupId(STORE, 'RENT'), amount: 10.005 })).rejects.toEqual(code('EXPENSE_AMOUNT_DECIMALS', 400));
    await expect(t.add({ groupId: starterGroupId(STORE, 'RENT'), amount: 10.5, currencyCode: 'JPY' })).rejects.toEqual(code('EXPENSE_AMOUNT_DECIMALS', 400));
  });

  it('a bill that is tracked and entered after its day is late; a repeating one is not', async () => {
    const t = setup();
    await t.add({ trackPayments: true });
    expect((await t.payments({ status: 'LATE' })).items).toEqual([]);
    await t.add({ repeat: 'ONCE', startDate: '2026-02-20', trackPayments: true });
    expect((await t.payments({ status: 'LATE' })).items).toEqual([expect.objectContaining({ date: '2026-02-20', status: 'LATE' })]);
  });
});

describe('hints', () => {
  it('need a matching word, in English or Arabic, and that source in the store', async () => {
    const all = { ads: true, courier: true, paymentFees: true, stock: true, packaging: true };
    const hints = async (name: string, sources = all) => (await setup('2026-03-10', sources).service.preview(STORE, input({ name }))).hints;
    expect(await hints('Facebook ads')).toEqual(['ADS_ALREADY_COUNTED']);
    expect(await hints('إعلانات فيسبوك')).toEqual(['ADS_ALREADY_COUNTED']);
    expect(await hints('Bosta shipping')).toEqual(['COURIER_ALREADY_COUNTED']);
    expect(await hints('مصاريف الشحن')).toEqual(['COURIER_ALREADY_COUNTED']);
    expect(await hints('Paymob')).toEqual(['PAYMENT_FEES_ALREADY_COUNTED']);
    expect(await hints('شراء بضاعة')).toEqual(['STOCK_ALREADY_PLANNED']);
    expect(await hints('Boxes and tape')).toEqual(['PACKAGING_ALREADY_COUNTED']);
    expect(await hints('كراتين تغليف')).toEqual(['PACKAGING_ALREADY_COUNTED']);
    expect(await hints('Packing team')).toEqual([]);
    expect(await hints('Boxes and tape', { ...all, packaging: false })).toEqual([]);
    expect(await hints('Facebook ads', { ...all, ads: false })).toEqual([]);
    expect(await hints('Office rent and leads')).toEqual([]);
    // The old cost `rent` goes on.
    expect(await hints(' RENT ')).toEqual(['SAME_NAME_EXISTS']);
  });
});

describe('one payment', () => {
  it('January rent: planned, paid with another amount, and undone', async () => {
    const t = setup('2026-01-20');
    const { id } = await t.add({ trackPayments: true, name: 'Office' });
    const without = await setup('2026-01-20').fixedIn('2026-01-01', '2026-01-31');
    const january = async () => Math.round(((await t.fixedIn('2026-01-01', '2026-01-31')) - without) * 100) / 100;
    t.state.today = '2026-02-03';
    expect(await january()).toBe(5000);
    expect((await t.payments({ status: 'LATE' })).items.map((p) => p.date)).toEqual(['2026-01-28']);
    const paid = await t.service.markPaid(STORE, 'u', id, '2026-01-01', { paidDate: '2026-02-03', amount: 5200 });
    expect(paid).toMatchObject({ date: '2026-01-28', planned: { amount: 5000 }, paid: { amount: 5200, storeAmount: 5200, date: '2026-02-03' }, paidAssumed: false, changed: false, status: 'PAID' });
    expect(await january()).toBe(5200);
    await expect(t.service.changePayment(STORE, 'u', id, '2026-01-01', { amount: 1 })).rejects.toEqual(code('EXPENSE_PAYMENT_PAID', 409));
    await expect(t.service.markPaid(STORE, 'u', id, '2026-01-01', { paidDate: '2026-02-02' })).rejects.toEqual(code('EXPENSE_PAYMENT_PAID', 409));
    await expect(t.service.remove(STORE, 'u', id)).rejects.toEqual(code('EXPENSE_PAYMENT_PAID', 409));
    expect(await t.service.removal(STORE, id)).toMatchObject({ allowed: false, reason: 'PAYMENT_MARKED_PAID' });
    expect(await t.service.markPaid(STORE, 'u', id, '2026-01-01', { paidDate: null })).toMatchObject({ paid: null, status: 'LATE' });
    expect(await january()).toBe(5000);
    expect(t.state.rows[0]!.payments).toEqual([]);
  });

  it('its own amount, skipped and reset touch no other payment', async () => {
    const t = setup();
    const { id } = await t.add();
    const months = async () => (await t.payments({ from: '2026-01-01', to: '2026-04-30' })).items.map((p) => [p.planned.amount, p.changed, p.status]);
    expect(await t.service.changePayment(STORE, 'u', id, '2026-03-01', { amount: 4000 })).toMatchObject({ planned: { amount: 4000 }, changed: true });
    expect(await months()).toEqual([[5000, false, 'PAID'], [5000, false, 'PAID'], [4000, true, 'UPCOMING'], [5000, false, 'UPCOMING']]);
    await t.service.changePayment(STORE, 'u', id, '2026-03-01', { skipped: true });
    expect(await months()).toEqual([[5000, false, 'PAID'], [5000, false, 'PAID'], [5000, false, 'SKIPPED'], [5000, false, 'UPCOMING']]);
    await expect(t.service.markPaid(STORE, 'u', id, '2026-03-01', { paidDate: '2026-03-10' })).rejects.toEqual(code('EXPENSE_PAYMENT_SKIPPED', 409));
    expect(await t.service.changePayment(STORE, 'u', id, '2026-03-01', { reset: true })).toMatchObject({ planned: { amount: 5000 }, changed: false, status: 'UPCOMING' });
    await expect(t.service.changePayment(STORE, 'u', id, '2026-03-02', { skipped: true })).rejects.toEqual(code('EXPENSE_PAYMENT_NOT_FOUND', 404));
    await expect(t.service.markPaid(STORE, 'u', id, '2026-03-01', { paidDate: '2026-03-11' })).rejects.toEqual(code('EXPENSE_PAID_IN_FUTURE', 400));
  });

  it('switching marking on makes nothing late from before, and off again takes payments as paid', async () => {
    const t = setup();
    const { id } = await t.add({ payDay: 5 });
    await t.service.patch(STORE, 'u', id, { trackPayments: true });
    expect((await t.payments({ from: '2026-01-01', to: '2026-03-31' })).items.map((p) => [p.status, p.paidAssumed])).toEqual([['PAID', true], ['PAID', true], ['PAID', true]]);
    t.state.today = '2026-04-20';
    expect((await t.payments({ status: 'LATE' })).items.map((p) => p.date)).toEqual(['2026-04-05']);
    expect((await t.list()).items[0]!.nextPayment).toMatchObject({ date: '2026-04-05', status: 'LATE' });
    await t.service.patch(STORE, 'u', id, { trackPayments: false });
    expect((await t.payments({ status: 'LATE' })).items).toEqual([]);
  });
});

describe('changes and ends', () => {
  it('a raise shows as the next change, and past months stay', async () => {
    const t = setup('2026-04-10');
    const { id } = await t.add();
    const march = await t.fixedIn('2026-03-01', '2026-03-31');
    const changed = await t.service.changePlan(STORE, 'u', id, { fromDate: '2026-04-16', amount: 6000 });
    expect(changed).toMatchObject({ amount: 5000, nextChange: { fromDate: '2026-04-16', amount: 6000 }, nextPayment: { date: '2026-04-28', planned: { amount: 6000 } } });
    expect(await t.fixedIn('2026-03-01', '2026-03-31')).toBe(march);
    expect((await t.service.read(STORE, id)).versions.map((v) => [v.version, v.fromDate, v.amount, v.groupName])).toEqual([[1, '2026-01-01', 5000, 'Salaries'], [2, '2026-04-16', 6000, 'Salaries']]);
    await expect(t.service.changePlan(STORE, 'u', id, { fromDate: '2026-03-31', amount: 1 })).rejects.toEqual(code('EXPENSE_CHANGE_IN_PAST', 400));
    const weekly = await t.add({ repeat: 'WEEKLY' });
    await expect(t.service.changePlan(STORE, 'u', weekly.id, { fromDate: '2026-04-16', payDay: 3 })).rejects.toEqual(code('EXPENSE_NO_PAY_DAY', 400));
  });

  it('cases 21 and 22: the end of a salary for the month before', async () => {
    const t = setup('2026-03-10');
    const { id } = await t.add({ coversMonth: 'BEFORE', payDay: 1, startDate: '2026-02-01' });
    expect(await t.service.endCheck(STORE, id, '2026-04-01')).toEqual({ allowed: true, earliestEndDate: '2026-03-01', lastPayment: { date: '2026-04-01', lastCoveredMonth: '2026-03' } });
    expect(await t.service.endCheck(STORE, id, '2026-02-28')).toMatchObject({ allowed: false, earliestEndDate: '2026-03-01' });
    await expect(t.service.end(STORE, 'u', id, '2026-02-28')).rejects.toMatchObject({ statusCode: 400, code: 'EXPENSE_END_TOO_EARLY', details: { earliestEndDate: '2026-03-01' } });
    expect(await t.service.end(STORE, 'u', id, '2026-03-01')).toMatchObject({ state: 'ENDED', endDate: '2026-03-01', nextPayment: null, lastPayment: { date: '2026-03-01', lastCoveredMonth: '2026-02' } });
    // Putting it back later in the same month is fine; two months later April would get a cost after it was over.
    expect((await t.service.endCheck(STORE, id, '2026-04-01')).allowed).toBe(true);
    t.state.today = '2026-05-10';
    await expect(t.service.end(STORE, 'u', id, '2026-06-01')).rejects.toEqual(code('EXPENSE_ENDED', 409));
  });

  it('an end does not drop a payment marked paid', async () => {
    const t = setup('2026-03-10');
    const { id } = await t.add({ payDay: 5 });
    expect((await t.service.endCheck(STORE, id, '2026-02-28')).allowed).toBe(true);
    await t.service.markPaid(STORE, 'u', id, '2026-03-01', { paidDate: '2026-03-05' });
    expect(await t.service.endCheck(STORE, id, '2026-02-28')).toMatchObject({ allowed: false, earliestEndDate: '2026-03-05' });
  });
});

describe('removing', () => {
  it('says which past months change, then counts nowhere, and keeps the row', async () => {
    const t = setup();
    const before = await t.fixedIn('2026-01-01', '2026-03-31');
    const { id } = await t.add();
    expect(await t.service.removal(STORE, id)).toEqual({ allowed: true, reason: null, pastMonths: [{ month: '2026-01', amount: 5000 }, { month: '2026-02', amount: 5000 }], restoresOldCost: null });
    expect(await t.service.remove(STORE, 'u', id)).toMatchObject({ state: 'REMOVED', canRemove: false, nextPayment: null });
    expect(await t.fixedIn('2026-01-01', '2026-03-31')).toBe(before);
    expect((await t.list()).items).toEqual([]);
    expect((await t.list({ state: 'REMOVED' })).items.map((e) => e.id)).toEqual([id]);
    await expect(t.service.patch(STORE, 'u', id, { name: 'x' })).rejects.toEqual(code('EXPENSE_REMOVED', 409));
  });
  it('cash only changes no past month', async () => {
    const t = setup();
    const { id } = await t.add({ kind: 'CASH_ONLY', groupId: null });
    expect((await t.service.removal(STORE, id)).pastMonths).toEqual([]);
  });
});

describe('an old monthly cost gets a payment day', () => {
  const day = (payDay: number) => ({ payDay, groupId: SALARIES, departmentId: null, trackPayments: true });
  it('from this month, or from next month when the day has passed, and nothing is late', async () => {
    for (const [payDay, start, first] of [[10, '2026-03-01', '2026-03-10'], [31, '2026-03-01', '2026-03-31'], [9, '2026-04-01', '2026-04-09']] as const) {
      const t = setup('2026-03-10');
      const a = await t.fixedIn('2026-01-01', '2026-06-30');
      expect((await t.list()).withoutPaymentDay.map((c) => [c.costKey, c.amount, c.currency])).toEqual([['salaries', 27500.5, 'EGP'], ['rent', 9300, 'EGP'], ['hosting', 99.99, 'USD'], ['later', 777.77, 'EGP']]);
      const moved = await t.service.setPaymentDay(STORE, 'u', 'rent', day(payDay));
      expect(moved).toMatchObject({ name: 'rent', amount: 9300, repeat: 'MONTHLY', startDate: start, nextPayment: { date: first } });
      expect((await t.payments({ status: 'LATE' })).items).toEqual([]);
      expect((await t.list()).withoutPaymentDay.map((c) => c.costKey)).not.toContain('rent');
      expect(await t.fixedIn('2026-01-01', '2026-06-30')).toBe(a);
      await expect(t.service.setPaymentDay(STORE, 'u', 'rent', day(1))).rejects.toEqual(code('FIXED_COST_MOVED', 409));
      await expect(t.costs.endFixed(STORE, 'rent', '2026-05')).rejects.toEqual(code('FIXED_COST_MOVED', 409));
    }
  });
  it('one that has ended is refused, and one that starts later starts then', async () => {
    const t = setup('2026-03-10');
    await expect(t.service.setPaymentDay(STORE, 'u', 'ended', day(20))).rejects.toEqual(code('FIXED_COST_ALREADY_ENDED', 409));
    expect(await t.service.setPaymentDay(STORE, 'u', 'later', day(5))).toMatchObject({ startDate: '2026-04-01', nextPayment: { date: '2026-04-05' } });
  });
  it('removing it brings the old cost back, and only the difference leaves a past month', async () => {
    const t = setup('2026-03-10');
    const before = await t.fixedIn('2026-03-01', '2026-05-31');
    const { id } = await t.service.setPaymentDay(STORE, 'u', 'rent', { ...day(20), trackPayments: false });
    await t.service.changePlan(STORE, 'u', id, { fromDate: '2026-04-01', amount: 10_000 });
    t.state.today = '2026-05-10';
    // March was 9,300 in both. April was 10,000 and goes back to 9,300.
    expect(await t.service.removal(STORE, id)).toEqual({ allowed: true, reason: null, pastMonths: [{ month: '2026-04', amount: 700 }], restoresOldCost: { name: 'rent', amount: 9300, currency: 'EGP' } });
    await t.service.remove(STORE, 'u', id);
    expect(await t.fixedIn('2026-03-01', '2026-05-31')).toBe(before);
  });
});

describe('a month', () => {
  it('a yearly 12,000 paid in January is 12,000 of payments and 1,000 of cost', async () => {
    const t = setup('2026-01-20');
    const old = await t.fixedIn('2026-01-01', '2026-01-31');
    await t.add({ repeat: 'YEARLY', amount: 12_000, payDay: 5, departmentId: 'd-x' });
    await t.add({ amount: 300, payDay: 25 });
    await t.add({ kind: 'CASH_ONLY', amount: 2000, groupId: null, payDay: 21 });
    await t.add({ currencyCode: 'EUR', amount: 7, payDay: 26 });
    const month = await t.service.month(STORE, '2026-01');
    expect(month.expenses).toEqual({ total: null, knownTotal: 12_300, paid: 12_000, stillToPay: null, notConverted: 1 });
    expect(month.cashOnly).toEqual({ total: 2000, knownTotal: 2000, paid: 0, stillToPay: 2000, notConverted: 0 });
    expect(month.cost).toEqual({ total: null, knownTotal: Math.round((old + 1000 + 300) * 100) / 100, notConverted: 1 });
    expect(month.departments).toEqual([{ id: 'd-x', name: 'X', total: 12_000, knownTotal: 12_000, paid: 12_000, stillToPay: 0, notConverted: 0 }, { id: null, name: null, total: null, knownTotal: 300, paid: 0, stillToPay: null, notConverted: 1 }]);
    expect(month.groups).toHaveLength(1);
    expect((await t.service.month(STORE, '2026-02')).expenses).toMatchObject({ knownTotal: 300 });
  });
  it('a payment due in January and paid in February belongs to January', async () => {
    const t = setup('2026-01-20');
    const { id } = await t.add({ trackPayments: true });
    t.state.today = '2026-02-03';
    await t.service.markPaid(STORE, 'u', id, '2026-01-01', { paidDate: '2026-02-03', amount: 5200 });
    expect((await t.service.month(STORE, '2026-01')).expenses).toEqual({ total: 5200, knownTotal: 5200, paid: 5200, stillToPay: 0, notConverted: 0 });
    expect((await t.service.month(STORE, '2026-02')).expenses).toEqual({ total: 5000, knownTotal: 5000, paid: 0, stillToPay: 5000, notConverted: 0 });
  });
});

describe('lists', () => {
  it('filter by state and by the department in effect now, and page', async () => {
    const t = setup('2026-03-10');
    const a = await t.add({ name: 'a', departmentId: 'd-x' });
    const b = await t.add({ name: 'b', endDate: '2026-02-28' });
    await t.service.changePlan(STORE, 'u', a.id, { fromDate: '2026-04-01', departmentId: null });
    const ids = async (query: object) => (await t.list(query)).items.map((e) => e.id);
    expect(await ids({})).toEqual([a.id, b.id]);
    expect(await ids({ state: 'ACTIVE' })).toEqual([a.id]);
    expect(await ids({ state: 'ENDED' })).toEqual([b.id]);
    expect(await ids({ departmentId: 'd-x' })).toEqual([a.id]);
    expect((await t.list({ limit: 1, page: 2 })).pagination).toEqual({ page: 2, limit: 1, total: 2, pages: 2 });
    t.state.today = '2026-04-02';
    expect(await ids({ departmentId: 'd-x' })).toEqual([]);
  });
});

it('does not announce a planned change that comes after the end', async () => {
  const t = setup();
  const { id } = await t.add();
  expect(await t.service.changePlan(STORE, 'u', id, { fromDate: '2026-07-01', amount: 6000 })).toMatchObject({ nextChange: { fromDate: '2026-07-01', amount: 6000 } });
  expect(await t.service.end(STORE, 'u', id, '2026-05-31')).toMatchObject({ nextChange: null });
});

describe('groups and departments', () => {
  it('six starters with a stable id, written only when they are used', async () => {
    const t = setup();
    const { groups } = await t.labels.groups(STORE);
    expect(groups.map((g) => [g.starterKey, g.category])).toEqual([['SALARIES', 'OPERATIONS'], ['RENT', 'OPERATIONS'], ['SOFTWARE', 'OPERATIONS'], ['UTILITIES', 'OPERATIONS'], ['AGENCY', 'MARKETING'], ['OTHER', 'OTHER']]);
    expect(t.state.groups).toEqual([]);
    await t.add();
    expect((await t.labels.groups(STORE)).groups.find((g) => g.id === SALARIES)).toMatchObject({ inUse: true, archived: false });
    expect(starterGroupId('other-store', 'SALARIES')).not.toBe(SALARIES);
    expect(SALARIES).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
  it('are renamed and archived, and an expense keeps the name', async () => {
    const t = setup();
    const { id } = await t.add();
    await t.labels.changeGroup(STORE, SALARIES, { name: 'People' });
    await t.labels.changeGroup(STORE, SALARIES, { archived: true });
    expect((await t.list()).items[0]).toMatchObject({ groupName: 'People', category: 'OPERATIONS' });
    // What is not chosen again may stay archived.
    expect(await t.service.changePlan(STORE, 'u', id, { fromDate: '2026-04-01', amount: 1 })).toMatchObject({ groupName: 'People' });
    await expect(t.labels.createGroup(STORE, { name: ' rent ', category: 'OTHER' })).rejects.toEqual(code('EXPENSE_GROUP_EXISTS', 409));
    expect(await t.labels.createGroup(STORE, { name: 'Salaries', category: 'MARKETING' })).toMatchObject({ name: 'Salaries', starterKey: null, category: 'MARKETING', inUse: false });
    await expect(t.labels.changeDepartment(STORE, 'none', { name: 'x' })).rejects.toEqual(code('EXPENSE_DEPARTMENT_NOT_FOUND', 404));
  });
});
