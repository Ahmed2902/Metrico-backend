import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { cashPlace } from '../../../src/modules/costs/expense-views.js';
import { paymentStatus, paymentsUntil } from '../../../src/modules/costs/expense-schedule.js';
import { addDateDays } from '../../../src/lib/store-dates.js';
import { OperatingCostService } from '../../../src/modules/costs/operating-cost.service.js';
import { allAnswers, convert, costReaders, costRepository, expense, NO_EXPENSES, OLD_FIXED, serviceWith, STORE, stored, TODAY, NO_LOSSES } from './existing-costs.fixture.js';

const now = () => new Date(`${TODAY}T10:00:00Z`);
const off = () => costReaders(new OperatingCostService(costRepository() as never, now, convert, NO_EXPENSES, NO_LOSSES));
const on = (...rows: Parameters<typeof serviceWith>[0]) => costReaders(serviceWith(rows));
/** A store without any old cost. */
const only = (...rows: Parameters<typeof serviceWith>[0]) => costReaders(serviceWith(rows, { fixed: [], oneOffs: [] }));
type Answers = Awaited<ReturnType<typeof allAnswers>>;

/** The answers without the fields that only exist while expenses are switched on. */
function withoutNewFields(answers: Answers) {
  const copy = JSON.parse(JSON.stringify(answers)) as Record<string, any>;
  delete copy.operatingYear.expenses;
  for (const key of ['moneyByDay', 'moneyByMonth']) {
    delete copy[key].total.expenses;
    if (copy[key].comparison) delete copy[key].comparison.total.expenses;
  }
  for (const key of ['forecast', 'forecastWithoutBalance'])
    for (const week of copy[key].weeks) {
      delete week.expensePayments;
      delete week.out.cashOnly;
    }
  return copy;
}
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const cents = (n: number) => Math.round(n * 100);

describe('expenses switched on without any expense', () => {
  it('every reader answers exactly what it did, in full', async () => {
    const [before, after] = [await allAnswers(off()), await allAnswers(on())];
    expect(withoutNewFields(after)).toEqual(plain(before));
  });
  it('the comparison itself notices a change', async () => {
    expect(withoutNewFields(await allAnswers(on(expense())))).not.toEqual(plain(await allAnswers(off())));
  });
  it('off: no answer has a new field', async () => {
    const answers = JSON.stringify(await allAnswers(off()));
    for (const field of ['"expenses"', '"cashOnly"', '"expensePayments"', '"covers"']) expect(answers).not.toContain(field);
  });
});

describe('cash only', () => {
  const loan = () => [expense({ kind: 'CASH_ONLY', amount: 3000, payDay: 22, groupId: null }), expense({ kind: 'CASH_ONLY', repeat: 'ONCE', startDate: '2026-03-19', amount: 800, groupId: null }), expense({ kind: 'CASH_ONLY', currencyCode: 'EUR', groupId: null })];
  it('changes no profit figure in any reader, only the forecast', async () => {
    const [without, withLoan] = [await allAnswers(on()), await allAnswers(on(...loan()))];
    for (const key of ['operatingYear', 'moneyByDay', 'moneyByMonth', 'monthPace', 'whatIf', 'scenarios', 'guardrails'] as const) expect(plain(withLoan[key]), key).toEqual(plain(without[key]));
    expect(plain(withLoan.forecast)).not.toEqual(plain(without.forecast));
  });
  it('is its own line in the forecast, inside the total', async () => {
    const [a, b] = [await on().forecast(), await on(loan()[0]!).forecast()];
    expect(b.weeks.map((w) => w.out.cashOnly)).toEqual([0, 3000, 0, 0, 0, 3000]); // 22 March, then 22 April in the week of 19 April
    expect(b.weeks[1]!.out.total! - a.weeks[1]!.out.total!).toBeCloseTo(3000, 6);
    expect(b.weeks[1]!.out.fixedCosts).toBe(a.weeks[1]!.out.fixedCosts);
  });
});

describe('5,000 a month for department X on day 28', () => {
  const salary = () => expense({ id: 'x', name: 'Team X', departmentId: 'd-x' });
  it('is 5,000 in the profit of every month and one payment on day 28 in the forecast', async () => {
    const t = only(salary());
    for (const [from, to] of [['2026-01-01', '2026-01-31'], ['2026-02-01', '2026-02-28'], ['2026-04-01', '2026-04-30']] as const) {
      const { total } = await t.money({ from, to, compare: 'false' });
      expect(total.fixedCosts.amount).toBe(5000);
      expect(total.expenses!.byDepartment).toEqual([{ id: 'd-x', name: 'Department X', amount: 5000, knownAmount: 5000, notConverted: 0 }]);
      expect(total.expenses!.byGroup).toEqual([{ id: 'g-salaries', name: 'Salaries', category: 'OPERATIONS', amount: 5000, knownAmount: 5000, notConverted: 0 }]);
    }
    const forecast = await t.forecast();
    expect(forecast.weeks.flatMap((w) => w.expensePayments!)).toEqual([{ expenseId: 'x', name: 'Team X', kind: 'EXPENSE', dueDate: '2026-03-28', amount: 5000, status: 'UPCOMING' }]);
    expect(forecast.weeks.map((w) => w.out.fixedCosts)).toEqual([0, 5000, 0, 0, 0, 0]);
    expect(forecast.assumptions.map((a) => a.key)).toContain('expenses_taken_as_paid');
    expect(forecast.assumptions.map((a) => a.key)).not.toContain('fixed_costs');
    expect(forecast.missing.map((m) => m.key)).not.toContain('fixed_costs');
  });
  it('the forecast takes a payment for the month before whole on its day (case 18)', async () => {
    const forecast = await only(expense({ coversMonth: 'BEFORE', payDay: 1, startDate: '2026-02-01' })).forecast();
    expect(forecast.weeks.flatMap((w) => w.expensePayments!.map((p) => [w.from, p.dueDate, p.amount]))).toEqual([['2026-03-29', '2026-04-01', 5000]]);
  });
});

describe('Money', () => {
  it('both lists add up exactly to fixed costs and one-off expenses, old costs with id null', async () => {
    const rows = [expense({ amount: 1234.57, departmentId: 'd-x' }), expense({ repeat: 'YEARLY', amount: 9999.99, groupId: 'g-agency' }), expense({ repeat: 'WEEKLY', amount: 77.77, startDate: '2026-01-06' }), expense({ repeat: 'ONCE', startDate: '2026-03-02', amount: 45.45 }), expense({ currencyCode: 'USD', amount: 10 })];
    for (const [from, to] of [['2026-03-01', '2026-03-20'], ['2026-02-11', '2026-03-05'], ['2026-03-07', '2026-03-07']]) {
      const { total, comparison } = await on(...rows).money({ from, to });
      for (const t of [total, comparison!.total]) {
        const all = cents(t.fixedCosts.amount!) + cents(t.oneOffExpenses.amount!);
        for (const list of [t.expenses!.byGroup, t.expenses!.byDepartment]) expect(list.reduce((s, g) => s + cents(g.amount!), 0)).toBe(all);
        expect(t.expenses!.byGroup.some((g) => g.id === null && g.category === 'OPERATIONS')).toBe(true);
      }
    }
  });
  it('a payment that cannot be converted leaves its days unknown, never 0, and counts once', async () => {
    const answer = await only(expense({ currencyCode: 'EUR', startDate: '2026-03-10' })).money({ from: '2026-03-08', to: '2026-03-12', compare: 'false' });
    expect(answer.buckets.map((b) => b.statement.fixedCosts.amount)).toEqual([0, 0, null, null, null]);
    expect(answer.buckets.map((b) => b.statement.netProfit.amount === null)).toEqual([false, false, true, true, true]);
    expect(answer.total.fixedCosts).toMatchObject({ amount: null, knownAmount: 0, notes: ['1 fixed charge(s) could not be converted to the store currency'] });
    expect(answer.total.expenses!.byGroup).toEqual([expect.objectContaining({ amount: null, knownAmount: 0, notConverted: 1 })]);
  });
});

describe('January rent, planned 5,000, paid with 5,200 on 3 February', () => {
  const rent = (payments: ReturnType<typeof stored>[]) => [expense({ startDate: '2026-01-01', endDate: '2026-02-28', trackPaymentsFrom: '2026-01-01', payments })];
  // February is paid too, so that only January is looked at.
  const february = stored('2026-02-01', { paidDate: '2026-02-28', paidAmount: 5000 });
  const at = async (payments: ReturnType<typeof stored>[]) => {
    const t = only(...rent(payments));
    const month = async (from: string, to: string) => (await t.money({ from, to, compare: 'false' })).total.fixedCosts.amount;
    const forecast = await t.forecast({}, { amount: 40_000, asOfDate: '2026-02-01' });
    return { january: await month('2026-01-01', '2026-01-31'), february: await month('2026-02-01', '2026-02-28'), opening: forecast.weeks[0]!.opening, now: forecast.weeks[0]!.expensePayments };
  };
  const late = [expect.objectContaining({ dueDate: '2026-01-28', amount: 5000, status: 'LATE' })];
  it('before, marked paid, and undone', async () => {
    // 40,000 on 1 February, less 700 to suppliers and 5,000 for February.
    const before = { january: 5000, february: 5000, opening: 34_300, now: late };
    expect(await at([february])).toEqual(before);
    expect(await at([february, stored('2026-01-01', { paidDate: '2026-02-03', paidAmount: 5200 })])).toEqual({ january: 5200, february: 5000, opening: 29_100, now: [] });
    expect(await at([february])).toEqual(before);
  });
});

describe('month pace', () => {
  const projected = async (...rows: Parameters<typeof on>) => {
    const pace = await only(...rows).monthPace();
    if (pace.state !== 'PROJECTED') throw new Error('expected a projection');
    return pace.netProfit.projected!;
  };
  it('counts what an expense costs in the whole month, exactly', async () => {
    const none = await projected();
    // Started on 16 March: 5 of 16 days so far, 5,000 in the month. The old formula would say 1,562.50 / 20 x 31 = 2,421.88.
    expect(none - (await projected(expense({ startDate: '2026-03-16' })))).toBeCloseTo(5000, 6);
    // 700 a week from 4 March: 28 days of 100 in March.
    expect(none - (await projected(expense({ repeat: 'WEEKLY', amount: 700, startDate: '2026-03-04' })))).toBeCloseTo(2800, 6);
    // Once, on a day still ahead.
    expect(none - (await projected(expense({ repeat: 'ONCE', amount: 250, startDate: '2026-03-28' })))).toBeCloseTo(250, 6);
    // 20 March is before its first covered day.
    expect(none - (await projected(expense({ coversMonth: 'BEFORE', payDay: 1, startDate: '2026-05-01' })))).toBe(0);
  });
  it('is unknown with an amount that cannot be converted, also when it is still ahead', async () => {
    const pace = await only(expense({ repeat: 'ONCE', currencyCode: 'EUR', startDate: '2026-03-28' })).monthPace();
    expect(pace).toMatchObject({ state: 'PROJECTED', netProfit: { projected: null, actual: expect.any(Number) } });
  });
});

describe('an old cost that got a payment day', () => {
  // Rent of 9,300: old until March, an expense on day 25 from March on.
  const moved = () => expense({ amount: 9300, payDay: 25, startDate: '2026-03-01', replacesFixedCostKey: 'rent', replacesFromMonth: '2026-03', trackPaymentsFrom: TODAY });
  it('every month keeps its total, and earlier months every day', async () => {
    const [a, b] = [await off().operating.operating(STORE, { from: '2025-12-01', to: '2026-04-30', days: 1 }), await on(moved()).operating.operating(STORE, { from: '2025-12-01', to: '2026-04-30', days: 1 })];
    expect(b.days).toEqual(a.days);
    expect(b.totals).toEqual(a.totals);
  });
  it('is in the forecast once, on its day, and nothing is late', async () => {
    const [a, b] = [await off().forecast(), await on(moved()).forecast()];
    // 300 a day left the spread: 2, 7 and 3 days in March, then 310 a day for 30 days of April.
    expect(b.weeks[0]!.out.fixedCosts! - a.weeks[0]!.out.fixedCosts!).toBeCloseTo(-600, 6);
    expect(b.weeks[1]!.out.fixedCosts! - a.weeks[1]!.out.fixedCosts!).toBeCloseTo(9300 - 2100, 6);
    expect(b.weeks.flatMap((w) => w.expensePayments!.map((p) => [p.dueDate, p.status]))).toEqual([['2026-03-25', 'DUE_SOON'], ['2026-04-25', 'UPCOMING']]);
  });
  it('one that was removed again counts as before', async () => {
    expect(withoutNewFields(await allAnswers(on({ ...moved(), voidedAt: now() })))).toEqual(plain(await allAnswers(off())));
  });
});

describe('every payment is in exactly one place of the forecast', () => {
  const days = Array.from({ length: 13 }, (_, i) => addDateDays('2026-03-10', i));
  it('for every mix of balance day, payment day, paid day, tracking and today', () => {
    let seen = 0;
    for (const today of ['2026-03-14', '2026-03-20'])
      for (const balance of [null, ...days.filter((d) => d <= today)])
        for (const date of days)
          for (const tracked of [null, '2026-03-12'])
            for (const paid of [null, ...days.filter((d) => d <= today)]) {
              const row = expense({ repeat: 'ONCE', startDate: date, trackPaymentsFrom: tracked, payments: paid ? [stored(date, { paidDate: paid, paidAmount: 10 })] : [] });
              const payment = paymentsUntil(row, date)[0]!;
              const status = paymentStatus(row, payment, today);
              const place = cashPlace({ ...status, payment, paid: paid ? { amount: 10, currency: 'EGP', storeAmount: 10, reason: null, date: paid } : null }, balance);
              const left = paid ?? (date <= today && (tracked === null || date < tracked) ? date : null);
              expect(place).toBe(left === null ? 'WEEKS' : balance !== null && left > balance ? 'SINCE_BALANCE' : 'IN_BALANCE');
              seen += 1;
            }
    // 13 days, tracked or not, and 6 balance days x 6 paid days (today the 14th) or 12 x 12 (the 20th).
    expect(seen).toBe(13 * 2 * (6 * 6 + 12 * 12));
  });

  it('and the forecast moves by its amount once, whatever the mix', async () => {
    const none = await only().forecast({}, { amount: 40_000, asOfDate: '2026-03-12' });
    for (const [date, tracked, paid, opening, inWeeks] of [
      ['2026-03-12', null, null, 0, 0], // on the day of the balance: in it
      ['2026-03-13', null, null, 100, 0],
      [TODAY, null, null, 100, 0],
      ['2026-03-13', '2026-03-01', null, 0, 100], // late: now
      ['2026-03-05', '2026-03-01', '2026-03-12', 0, 0],
      ['2026-03-05', '2026-03-01', '2026-03-13', 100, 0],
      ['2026-06-30', '2026-03-01', '2026-03-15', 100, 0], // paid long before its day, after the last week
      ['2026-04-02', null, null, 0, 100],
      ['2026-06-30', null, null, 0, 0], // after the last week
    ] as const) {
      const row = expense({ repeat: 'ONCE', amount: 100, startDate: date, endDate: date, trackPaymentsFrom: tracked, payments: paid ? [stored(date, { paidDate: paid, paidAmount: 100 })] : [] });
      const answer = await only(row).forecast({}, { amount: 40_000, asOfDate: '2026-03-12' });
      expect(none.weeks[0]!.opening! - answer.weeks[0]!.opening!, `${date} ${paid} opening`).toBeCloseTo(opening, 6);
      expect(answer.weeks.flatMap((w) => w.expensePayments!).reduce((s, p) => s + p.amount!, 0), `${date} ${paid} weeks`).toBe(inWeeks);
      expect(none.weeks.at(-1)!.closing! - answer.weeks.at(-1)!.closing!, `${date} ${paid} closing`).toBeCloseTo(opening + inWeeks, 6);
    }
  });
});

describe('the migration', () => {
  it('touches no existing table and no row', () => {
    const sql = readFileSync(new URL('../../../prisma/migrations/20270104000000_expenses/migration.sql', import.meta.url), 'utf8').replace(/--.*$/gm, '');
    expect([...sql.matchAll(/ALTER TABLE "(\w+)"/g)].map((m) => m[1]).filter((t) => !t!.startsWith('Expense'))).toEqual([]);
    expect(sql).not.toMatch(/\b(UPDATE|INSERT|DROP|TRUNCATE)\b(?! CASCADE)/);
    for (const table of ['ExpenseGroup', 'ExpenseDepartment', 'Expense', 'ExpenseVersion', 'ExpensePayment']) expect(sql).toContain(`'${table}'`);
    expect(OLD_FIXED.length).toBeGreaterThan(0);
  });
});
