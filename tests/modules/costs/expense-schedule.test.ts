import { describe, expect, it } from 'vitest';

import { applyChange, dailyShares, earliestEndDate, endAllowed, firstVersion, lastPayment, paymentStatus, paymentsUntil, type ExpensePlan, type PlanInput } from '../../../src/modules/costs/expense-schedule.js';

const plan = (over: Partial<PlanInput> = {}): ExpensePlan => {
  const input: PlanInput = { repeat: 'MONTHLY', coversMonth: 'SAME', startDate: '2026-01-01', endDate: null, amount: 5000, currencyCode: 'EGP', payDay: 28, groupId: 'g', departmentId: null, ...over };
  return { repeat: input.repeat, coversMonth: input.coversMonth, startDate: input.startDate, endDate: input.endDate, trackPaymentsFrom: null, versions: [firstVersion(input)], payments: [] };
};
/** Cost per day in cents, of every payment whose days start up to `until`. */
function costs(p: ExpensePlan, until: string, digits = 2) {
  const days = new Map<string, number>();
  for (const payment of paymentsUntil(p, until)) for (const day of dailyShares(p, payment, Math.round((payment.stored?.paidAmount ?? payment.planned) * 10 ** digits))) days.set(day.date, (days.get(day.date) ?? 0) + day.minor);
  return days;
}
const month = (p: ExpensePlan, m: string, digits = 2) => [...costs(p, `${m}-31`, digits)].filter(([d]) => d.startsWith(m)).sort(([a], [b]) => a.localeCompare(b)).map(([, minor]) => minor);
const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
/** "1 x 16130, 30 x 16129" as [[1, 16130], [30, 16129]]. */
const runs = (xs: number[]) => xs.reduce<Array<[number, number]>>((out, x) => (out.at(-1)?.[1] === x ? ((out.at(-1)![0] += 1), out) : [...out, [1, x]]), []);
const dates = (p: ExpensePlan, until: string) => paymentsUntil(p, until).filter((x) => x.date <= until).map((x) => x.date);
const change = (p: ExpensePlan, today: string, c: object) => {
  const result = applyChange(p, { fromDate: today, ...c }, today);
  if ('error' in result) throw new Error(result.error);
  return { ...p, versions: result.versions };
};

describe('the worked cases of the contract (docs/EXPENSES.md, Covered periods)', () => {
  it('1: 5,000 on day 28', () => {
    const p = plan();
    expect(runs(month(p, '2026-01'))).toEqual([[1, 16130], [30, 16129]]); // 161.30 + 30 x 161.29 = 5,000.00
    expect(runs(month(p, '2026-02'))).toEqual([[4, 17858], [24, 17857]]); // 714.32 + 4,285.68
    expect(runs(month(p, '2026-04'))).toEqual([[20, 16667], [10, 16666]]); // 3,333.40 + 1,666.60
    for (const m of ['2026-01', '2026-02', '2026-04']) expect(total(month(p, m))).toBe(500000);
  });
  it('2: February of a leap year', () => {
    const feb = month(plan({ startDate: '2028-01-01' }), '2028-02');
    expect(runs(feb)).toEqual([[11, 17242], [18, 17241]]); // 1,896.62 + 3,103.38
    expect(total(feb)).toBe(500000);
  });
  it('3: day 31 is the last day of a shorter month', () => {
    expect(dates(plan({ payDay: 31 }), '2026-04-30')).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
    expect(dates(plan({ payDay: 31, startDate: '2028-02-01' }), '2028-02-29')).toEqual(['2028-02-29']);
  });
  it('4: 100.00 over 3 days', () => {
    expect(month(plan({ amount: 100, payDay: 30, startDate: '2026-04-28' }), '2026-04')).toEqual([3334, 3333, 3333]);
  });
  it('5: 100.00 over 31 days', () => {
    expect(runs(month(plan({ amount: 100 }), '2026-03'))).toEqual([[18, 323], [13, 322]]); // 58.14 + 41.86
  });
  it('6: a start in the middle of the month', () => {
    expect(runs(month(plan({ startDate: '2026-03-16' }), '2026-03'))).toEqual([[16, 31250]]);
    const day5 = plan({ startDate: '2026-03-16', payDay: 5 });
    expect(dates(day5, '2026-04-30')).toEqual(['2026-04-05']);
    expect(month(day5, '2026-03')).toEqual([]);
    expect(total(month(day5, '2026-04'))).toBe(500000);
  });
  it('7: ends on 10 April', () => {
    expect(dates(plan({ endDate: '2026-04-10' }), '2026-12-31').at(-1)).toBe('2026-03-28');
    const day1 = plan({ endDate: '2026-04-10', payDay: 1 });
    expect(dates(day1, '2026-12-31').at(-1)).toBe('2026-04-01');
    expect(month(day1, '2026-04')).toHaveLength(30);
    expect(total(month(day1, '2026-04'))).toBe(500000);
    expect(month(day1, '2026-05')).toEqual([]);
  });
  it('8: a raise to 6,000 from 16 April', () => {
    const raise = { fromDate: '2026-04-16', amount: 6000 };
    const day28 = change(plan(), '2026-04-10', raise);
    expect(runs(month(day28, '2026-04'))).toEqual([[30, 20000]]);
    expect(total(month(day28, '2026-03'))).toBe(500000);
    const day5 = change(plan({ payDay: 5 }), '2026-04-10', raise);
    expect(total(month(day5, '2026-04'))).toBe(500000);
    expect(runs(month(day5, '2026-05'))).toEqual([[26, 19355], [5, 19354]]); // 5,032.30 + 967.70 = 6,000.00
  });
  it('9: March skipped', () => {
    const p = { ...plan(), payments: [{ periodStart: '2026-03-01', plannedAmount: null, skipped: true, paidDate: null, paidAmount: null }] };
    expect(month(p, '2026-03')).toEqual([]);
    for (const m of ['2026-02', '2026-04']) expect(month(p, m)).toEqual(month(plan(), m));
    expect(paymentsUntil(p, '2026-03-31').map((x) => paymentStatus(p, x, '2026-03-31').status)).toEqual(['PAID', 'PAID', 'SKIPPED']);
  });
  it('10: 700 a week from Wednesday 28 January', () => {
    const p = plan({ repeat: 'WEEKLY', amount: 700, payDay: null, startDate: '2026-01-28', endDate: '2026-02-03' });
    expect(month(p, '2026-01')).toEqual([10000, 10000, 10000, 10000]);
    expect(month(p, '2026-02')).toEqual([10000, 10000, 10000]);
    expect(dates({ ...p, endDate: null }, '2026-02-10')).toEqual(['2026-01-28', '2026-02-04']);
  });
  it('11: 1,000 every 2 weeks from 20 February', () => {
    const p = plan({ repeat: 'BIWEEKLY', amount: 1000, payDay: null, startDate: '2026-02-20', endDate: '2026-02-20' });
    const days = [...costs(p, '2026-03-31').values()];
    expect(runs(days)).toEqual([[12, 7143], [2, 7142]]); // 857.16 + 142.84
    expect(total(month(p, '2026-02'))).toBe(64287); // 9 x 71.43
    expect(total(month(p, '2026-03'))).toBe(35713); // 3 x 71.43 + 2 x 71.42
  });
  it('12: 3,000 a quarter from 10 January', () => {
    const p = plan({ repeat: 'QUARTERLY', amount: 3000, payDay: 10, startDate: '2026-01-10' });
    expect(runs(month(p, '2026-01'))).toEqual([[10, 4546], [12, 4545]]); // 454.60 + 545.40
    expect(runs(month(p, '2026-02'))).toEqual([[12, 3572], [16, 3571]]); // 428.64 + 571.36
    expect(runs(month(p, '2026-03'))).toEqual([[25, 3226], [6, 3225]]); // 806.50 + 193.50
    expect(paymentsUntil(p, '2026-04-10')[1]).toMatchObject({ date: '2026-04-10', covers: { from: '2026-04-01', to: '2026-06-30' } });
  });
  it('13: a year, equal in every month, also in a leap year', () => {
    for (const year of ['2026', '2028']) {
      const p = plan({ repeat: 'YEARLY', amount: 12000, payDay: 1, startDate: `${year}-01-01` });
      for (let m = 1; m <= 12; m += 1) expect(total(month(p, `${year}-${String(m).padStart(2, '0')}`))).toBe(100000);
    }
    const small = plan({ repeat: 'YEARLY', amount: 100, payDay: 1 });
    // 4 x 8.34 + 8 x 8.33 = 33.36 + 66.64
    expect(runs(Array.from({ length: 12 }, (_, i) => total(month(small, `2026-${String(i + 1).padStart(2, '0')}`))))).toEqual([[4, 834], [8, 833]]);
  });
  it('14: a year from 29 February', () => {
    const p = plan({ repeat: 'YEARLY', amount: 12000, payDay: 29, startDate: '2028-02-29' });
    const [first, second] = paymentsUntil(p, '2029-02-28');
    expect(first!.covers).toEqual({ from: '2028-02-29', to: '2029-01-31' });
    expect(month(p, '2028-02')).toEqual([100000]);
    expect(second!.date).toBe('2029-02-28');
  });
  it('15: 250 once', () => {
    expect([...costs(plan({ repeat: 'ONCE', amount: 250, payDay: null, startDate: '2026-03-05' }), '2027-12-31')]).toEqual([['2026-03-05', 25000]]);
  });
  it('16: a currency without cents', () => {
    expect(runs(month(plan({ amount: 1000, currencyCode: 'JPY' }), '2026-01', 0))).toEqual([[8, 33], [23, 32]]); // 264 + 736
  });
  const before = (over: Partial<PlanInput> = {}) => plan({ payDay: 1, coversMonth: 'BEFORE', startDate: '2026-02-01', ...over });
  it('17 and 18: a payment for the month before it, whole on its day', () => {
    expect(runs(month(before(), '2026-01'))).toEqual([[1, 16130], [30, 16129]]);
    expect(runs(month(before(), '2026-02'))).toEqual([[4, 17858], [24, 17857]]);
    expect(paymentsUntil(before(), '2026-02-28').map((x) => [x.date, x.planned])).toEqual([['2026-02-01', 5000], ['2026-03-01', 5000]]);
  });
  it('19: the first one can cover a month already over', () => {
    expect(paymentsUntil(before({ startDate: '2026-01-01' }), '2025-12-31')[0]).toMatchObject({ date: '2026-01-01', covers: { from: '2025-12-01', to: '2025-12-31' } });
  });
  it('20: a raise means the covered month', () => {
    const p = change(before({ startDate: '2026-01-01' }), '2026-01-10', { fromDate: '2026-01-01', amount: 6000 });
    expect(paymentsUntil(p, '2026-01-31').map((x) => [x.date, x.planned])).toEqual([['2026-01-01', 5000], ['2026-02-01', 6000]]);
    expect(runs(month(p, '2026-01'))).toEqual([[26, 19355], [5, 19354]]);
    expect(applyChange(p, { fromDate: '2025-12-31', amount: 6000 }, '2026-01-10')).toEqual({ error: 'EXPENSE_CHANGE_IN_PAST' });
  });
  it('21: the last month worked is March', () => {
    for (const endDate of ['2026-04-01', '2026-04-20']) expect(lastPayment(before({ endDate }))).toEqual({ date: '2026-04-01', lastCoveredMonth: '2026-03' });
    expect(lastPayment(before({ endDate: '2026-03-31' }))).toEqual({ date: '2026-03-01', lastCoveredMonth: '2026-02' });
  });
  it('22: the earliest end keeps the last month already over', () => {
    expect(earliestEndDate(before(), '2026-03-10')).toBe('2026-03-01');
    const ended = { ...before(), endDate: '2026-03-01' };
    expect(lastPayment(ended)).toEqual({ date: '2026-03-01', lastCoveredMonth: '2026-02' });
    expect(month(ended, '2026-03')).toEqual([]);
    expect(endAllowed(before(), '2026-02-28', '2026-03-10')).toBe(false);
    expect(earliestEndDate(before({ payDay: 28 }), '2026-03-10')).toBe('2026-03-28');
  });
});

describe('statuses', () => {
  const p = plan();
  const of = (tracked: string | null, today: string, stored: object | null = null) => {
    const q = { ...p, trackPaymentsFrom: tracked, payments: stored ? [{ periodStart: '2026-01-01', plannedAmount: null, skipped: false, paidDate: null, paidAmount: null, ...stored }] : [] };
    return paymentStatus(q, paymentsUntil(q, '2026-01-31')[0]!, today);
  };
  it('taken as paid on its day when nobody marks payments', () => {
    expect(of(null, '2026-01-28')).toEqual({ status: 'PAID', paidAssumed: true });
    expect(of(null, '2026-01-27')).toEqual({ status: 'DUE_SOON', paidAssumed: false });
    expect(of(null, '2026-01-21')).toEqual({ status: 'DUE_SOON', paidAssumed: false });
    expect(of(null, '2026-01-20')).toEqual({ status: 'UPCOMING', paidAssumed: false });
  });
  it('late after its day when they are marked, and nothing from before that began is late', () => {
    expect(of('2026-01-01', '2026-01-28')).toEqual({ status: 'DUE_SOON', paidAssumed: false });
    expect(of('2026-01-01', '2026-01-29')).toEqual({ status: 'LATE', paidAssumed: false });
    expect(of('2026-01-29', '2026-02-20')).toEqual({ status: 'PAID', paidAssumed: true });
    expect(of('2026-01-01', '2026-02-20', { paidDate: '2026-02-03', paidAmount: 5200 })).toEqual({ status: 'PAID', paidAssumed: false });
  });
});

describe('January rent of 5,000 paid with 5,200 on 3 February, and undone', () => {
  it('moves January only, and comes back', () => {
    const planned = plan({ startDate: '2026-01-01' });
    const paid = { ...planned, payments: [{ periodStart: '2026-01-01', plannedAmount: null, skipped: false, paidDate: '2026-02-03', paidAmount: 5200 }] };
    expect(runs(month(paid, '2026-01'))).toEqual([[6, 16775], [25, 16774]]); // 1,006.50 + 4,193.50 = 5,200.00
    expect(month(paid, '2026-02')).toEqual(month(planned, '2026-02'));
    expect(total(month({ ...paid, payments: [] }, '2026-01'))).toBe(500000);
  });
});

describe('a change of the plan', () => {
  const may = (p: ExpensePlan) => paymentsUntil(p, '2026-07-31').map((x) => [x.date, x.planned]);
  it('a new payment day before the change starts leaves that one payment on its old day', () => {
    const p = change(plan(), '2026-04-10', { fromDate: '2026-04-16', payDay: 5 });
    expect(dates(p, '2026-06-30')).toEqual(['2026-01-28', '2026-02-28', '2026-03-28', '2026-04-28', '2026-05-05', '2026-06-05']);
  });
  it('a second change of the same payment takes the place of the first, and a later one stays', () => {
    let p = change(plan({ startDate: '2026-04-01' }), '2026-04-01', { fromDate: '2026-06-01', amount: 7000 });
    p = change(p, '2026-04-01', { fromDate: '2026-05-01', amount: 5500 });
    p = change(p, '2026-04-01', { fromDate: '2026-05-10', amount: 6000 });
    expect(p.versions).toHaveLength(3);
    expect(may(p)).toEqual([['2026-04-28', 5000], ['2026-05-28', 6000], ['2026-06-28', 7000], ['2026-07-28', 7000]]);
  });
  it('what a later change did not touch follows the earlier one', () => {
    let p = change(plan({ startDate: '2026-04-01' }), '2026-04-01', { fromDate: '2026-06-01', amount: 7000 });
    p = change(p, '2026-04-01', { fromDate: '2026-05-01', groupId: 'other' });
    expect(p.versions.map((v) => [v.amount, v.groupId])).toEqual([[5000, 'g'], [5000, 'other'], [7000, 'other']]);
  });
  it('is refused before this month, and when no payment follows', () => {
    expect(applyChange(plan(), { fromDate: '2026-03-31', amount: 1 }, '2026-04-10')).toEqual({ error: 'EXPENSE_CHANGE_IN_PAST' });
    expect(applyChange(plan({ endDate: '2026-04-28' }), { fromDate: '2026-04-29', amount: 1 }, '2026-04-10')).toEqual({ error: 'EXPENSE_NO_PAYMENT_LEFT' });
  });
  it('a payment marked paid has to be undone first', () => {
    const p = { ...plan(), payments: [{ periodStart: '2026-04-01', plannedAmount: null, skipped: false, paidDate: '2026-04-09', paidAmount: 5000 }] };
    expect(applyChange(p, { fromDate: '2026-04-01', amount: 1 }, '2026-04-10')).toEqual({ error: 'EXPENSE_PAYMENT_PAID' });
    expect(applyChange(p, { fromDate: '2026-04-29', amount: 1 }, '2026-04-10')).toHaveProperty('versions');
  });
});

describe('random plans', () => {
  // A small seeded generator: a failure is repeatable.
  let seed = 20260324;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!;
  const int = (from: number, to: number) => from + Math.floor(random() * (to - from + 1));
  const day = (from: number, to: number) => new Date(Date.UTC(2026, 0, 1 + int(from, to))).toISOString().slice(0, 10);
  const REPEATS = ['ONCE', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY'] as const;
  const randomPlan = () => {
    const repeat = pick(REPEATS);
    return plan({ repeat, coversMonth: repeat === 'MONTHLY' && random() < 0.5 ? 'BEFORE' : 'SAME', payDay: ['MONTHLY', 'QUARTERLY', 'YEARLY'].includes(repeat) ? int(1, 31) : null, startDate: day(0, 800), amount: int(1, 9_999_999) / 100 });
  };
  const HORIZON = '2031-12-31';

  it('the days of a payment add up to it exactly, for every repeat', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 400; i += 1) {
      const p = randomPlan();
      seen.add(p.repeat);
      for (const payment of paymentsUntil(p, '2029-12-31')) {
        const shares = dailyShares(p, payment, Math.round(payment.planned * 100));
        expect(total(shares.map((s) => s.minor))).toBe(Math.round(payment.planned * 100));
        expect([shares[0]!.date, shares.at(-1)!.date]).toEqual([payment.covers.from, payment.covers.to]);
      }
    }
    expect(seen.size).toBe(REPEATS.length);
  });

  it('periods follow each other without a gap or an overlap, one payment each, never before the start', () => {
    for (let i = 0; i < 300; i += 1) {
      let p = randomPlan();
      const today = p.startDate;
      for (let c = 0; c < 4; c += 1) {
        const result = applyChange(p, { fromDate: day(0, 1500), ...(random() < 0.6 ? { amount: int(1, 90_000) } : {}), ...(p.versions[0]!.payDay !== null && random() < 0.6 ? { payDay: int(1, 31) } : {}) }, today);
        if ('versions' in result) p = { ...p, versions: result.versions };
      }
      const payments = paymentsUntil(p, HORIZON);
      expect(new Set(payments.map((x) => x.periodStart)).size).toBe(payments.length);
      payments.forEach((x, n) => {
        expect(x.date >= p.startDate).toBe(true);
        if (n === 0) return;
        expect(x.date > payments[n - 1]!.date).toBe(true);
        expect(Date.parse(x.covers.from) - Date.parse(payments[n - 1]!.covers.to)).toBe(86_400_000);
      });
    }
  });

  it('a change never moves a month before the current one, and an allowed end does not either', () => {
    for (let i = 0; i < 300; i += 1) {
      const p = randomPlan();
      const today = day(0, 1200);
      const thisMonth = `${today.slice(0, 7)}-01`;
      const earlier = (q: ExpensePlan) => [...costs(q, HORIZON)].filter(([d]) => d < thisMonth);
      const kept = earlier(p);
      const changed = applyChange(p, { fromDate: day(0, 1500), amount: int(1, 90_000), ...(p.versions[0]!.payDay !== null ? { payDay: int(1, 31) } : {}) }, today);
      if ('versions' in changed) expect(earlier({ ...p, versions: changed.versions })).toEqual(kept);
      const endDate = day(0, 1500);
      if (endAllowed(p, endDate, today)) expect(earlier({ ...p, endDate })).toEqual(kept);
      const earliest = earliestEndDate(p, today);
      expect(earlier({ ...p, endDate: earliest })).toEqual(kept);
    }
  });

  it('a quarter and a year are equal per month, up to one cent', () => {
    for (let i = 0; i < 100; i += 1) {
      const repeat = pick(['QUARTERLY', 'YEARLY'] as const);
      const p = plan({ repeat, payDay: int(1, 31), startDate: day(0, 800), amount: int(1000, 9_999_999) / 100 });
      const payment = paymentsUntil(p, HORIZON)[0]!;
      const byMonth = new Map<string, number>();
      for (const s of dailyShares(p, payment, Math.round(payment.planned * 100))) byMonth.set(s.date.slice(0, 7), (byMonth.get(s.date.slice(0, 7)) ?? 0) + s.minor);
      expect(byMonth.size).toBe(repeat === 'YEARLY' ? 12 : 3);
      expect(Math.max(...byMonth.values()) - Math.min(...byMonth.values())).toBeLessThanOrEqual(1);
    }
  });
});

describe('two changes that meet', () => {
  const rows = (p: ExpensePlan, from: string, to: string) => paymentsUntil(p, to).filter((x) => x.date >= from).map((x) => [x.date, x.planned, x.version.currencyCode]);

  it('a second new day for the same payment keeps the day that payment had', () => {
    // The payment of October 2028 was moved to day 13. From 13 October on day 6: it is already past, so it stays on 13 October.
    const quarterly = change(plan({ repeat: 'QUARTERLY', payDay: 1, startDate: '2028-07-01' }), '2028-07-24', { payDay: 13 });
    expect(dates(quarterly, '2028-12-31')).toEqual(['2028-07-01', '2028-10-13']);
    expect(dates(change(quarterly, '2028-07-24', { fromDate: '2028-10-13', payDay: 6 }), '2029-01-31')).toEqual(['2028-07-01', '2028-10-13', '2029-01-06']);
    // Day 11, from 16 April 2027 day 30: first in April. A third day from 13 May keeps the 30th for May.
    const monthly = change(plan({ payDay: 11, startDate: '2026-04-30' }), '2027-04-16', { payDay: 30 });
    const again = change(monthly, '2027-04-16', { fromDate: '2027-05-13', payDay: 1 });
    expect(dates(again, '2027-06-30')).toContain('2027-05-30');
    expect(dates(again, '2027-06-30')).not.toContain('2027-05-11');
  });

  it('a planned raise keeps its amount and its currency when the plan before it changes currency', () => {
    const raise = change(plan(), '2026-04-10', { fromDate: '2026-07-01', amount: 6000 });
    const p = change(raise, '2026-04-10', { fromDate: '2026-05-01', amount: 100, currencyCode: 'USD' });
    expect(rows(p, '2026-04-01', '2026-08-31')).toEqual([['2026-04-28', 5000, 'EGP'], ['2026-05-28', 100, 'USD'], ['2026-06-28', 100, 'USD'], ['2026-07-28', 6000, 'EGP'], ['2026-08-28', 6000, 'EGP']]);
    // A planned new day set no amount: it follows.
    const newDay = change(change(plan(), '2026-04-10', { fromDate: '2026-07-01', payDay: 5 }), '2026-04-10', { fromDate: '2026-05-01', amount: 100, currencyCode: 'USD' });
    expect(rows(newDay, '2026-06-01', '2026-08-31').map((r) => [r[1], r[2]])).toEqual([[100, 'USD'], [100, 'USD'], [100, 'USD']]);
  });

  it('a new day does not take away the last payment before the end', () => {
    expect(applyChange(plan({ payDay: 5, endDate: '2026-04-10' }), { fromDate: '2026-04-01', payDay: 28 }, '2026-04-02')).toEqual({ error: 'EXPENSE_CHANGE_AFTER_END' });
    expect(applyChange(plan({ payDay: 1, coversMonth: 'BEFORE', endDate: '2026-04-01' }), { fromDate: '2026-03-01', payDay: 28 }, '2026-03-10')).toEqual({ error: 'EXPENSE_CHANGE_AFTER_END' });
    expect(applyChange(plan({ payDay: 5, endDate: '2026-04-30' }), { fromDate: '2026-04-01', payDay: 28 }, '2026-04-02')).toHaveProperty('versions');
  });

  it('a planned raise starts with the first payment on or after its own date, also after a new day', () => {
    const raiseOn = (payDay: number) => change(plan({ payDay }), '2026-04-02', { fromDate: '2026-05-16', amount: 6000 });
    expect(rows(change(raiseOn(28), '2026-04-02', { fromDate: '2026-04-29', payDay: 5 }), '2026-04-01', '2026-06-30')).toEqual([['2026-04-28', 5000, 'EGP'], ['2026-05-05', 5000, 'EGP'], ['2026-06-05', 6000, 'EGP']]);
    expect(rows(change(raiseOn(28), '2026-04-02', { fromDate: '2026-04-05', payDay: 5 }), '2026-04-01', '2026-06-30')).toEqual([['2026-04-05', 5000, 'EGP'], ['2026-05-05', 5000, 'EGP'], ['2026-06-05', 6000, 'EGP']]);
    expect(rows(change(raiseOn(5), '2026-04-02', { payDay: 28 }), '2026-04-01', '2026-06-30')).toEqual([['2026-04-28', 5000, 'EGP'], ['2026-05-28', 6000, 'EGP'], ['2026-06-28', 6000, 'EGP']]);
  });

  it('what is entered now wins over a planned change that takes the same payment', () => {
    // Quarterly, day 29. December stays on the 29th, because the 11th is over; it carries the new amount, not the planned one.
    const quarterly = change(plan({ repeat: 'QUARTERLY', payDay: 29, startDate: '2026-06-07', amount: 5 }), '2026-06-10', { fromDate: '2026-12-19', amount: 715976 });
    const q = change(quarterly, '2026-12-12', { fromDate: '2026-12-09', amount: 756914, payDay: 11 });
    expect(rows(q, '2026-12-01', '2027-04-30')).toEqual([['2026-12-29', 756914, 'EGP'], ['2027-03-11', 756914, 'EGP']]);
    // Monthly, day 1, planned from 9 June (so from July). On day 20 the plan would start in June, the payment this change starts with.
    const monthly = change(plan({ payDay: 1, startDate: '2027-01-01', amount: 5 }), '2027-05-06', { fromDate: '2027-06-09', amount: 656744 });
    const m = change(monthly, '2027-05-06', { fromDate: '2027-05-25', amount: 228603, payDay: 20 });
    expect(rows(m, '2027-05-01', '2027-07-31')).toEqual([['2027-05-01', 5, 'EGP'], ['2027-06-20', 228603, 'EGP'], ['2027-07-20', 228603, 'EGP']]);
    // Only a new day entered: the planned amount stays.
    expect(rows(change(monthly, '2027-05-06', { fromDate: '2027-05-25', payDay: 20 }), '2027-06-01', '2027-07-31')).toEqual([['2027-06-20', 656744, 'EGP'], ['2027-07-20', 656744, 'EGP']]);
  });

  it('a payment still ahead does not become paid by a new day that is over', () => {
    const p = change(plan({ trackPayments: true } as never), '2026-03-20', { fromDate: '2026-03-01', payDay: 5 });
    const tracked = { ...p, trackPaymentsFrom: '2026-03-10' };
    const march = paymentsUntil(tracked, '2026-04-30').find((x) => x.periodStart === '2026-03-01')!;
    expect([march.date, paymentStatus(tracked, march, '2026-03-20').status]).toEqual(['2026-03-28', 'UPCOMING']);
    expect(dates(p, '2026-04-30').at(-1)).toBe('2026-04-05');
  });

  it('chains of changes: one version per period in order, no payment before its change, none lost or doubled', () => {
    let seed = 7;
    const int = (a: number, b: number) => ((seed = (seed * 48271) % 2147483647), a + (seed % (b - a + 1)));
    const day = (offset: number) => new Date(Date.UTC(2026, 0, 1) + offset * 86_400_000).toISOString().slice(0, 10);
    for (let run = 0; run < 3000; run += 1) {
      let p = plan({ repeat: (['MONTHLY', 'QUARTERLY', 'YEARLY'] as const)[int(0, 2)]!, payDay: int(1, 31), startDate: day(int(0, 60)) });
      let now = int(0, 90);
      for (let step = 0; step < 5; step += 1) {
        const today = day((now += int(0, 60)));
        const fromDate = day(now + int(0, 400));
        const asked = { fromDate, ...(int(0, 1) ? { amount: int(1, 9000) } : {}), ...(int(0, 1) ? { payDay: int(1, 31) } : {}), ...(int(0, 3) === 0 ? { groupId: `g${int(1, 4)}` } : {}), ...(int(0, 5) === 0 ? { currencyCode: ['EGP', 'USD'][int(0, 1)]! } : {}), ...(int(0, 3) === 0 ? { departmentId: int(0, 1) ? 'd1' : null } : {}) };
        const result = applyChange(p, asked, today);
        if ('error' in result) continue;
        const next = { ...p, versions: result.versions };
        const starts = next.versions.map((v) => v.fromPeriodStart);
        const [before, after] = [p, next].map((x) => paymentsUntil(x, day(now + 900))) as [ReturnType<typeof paymentsUntil>, ReturnType<typeof paymentsUntil>];
        const periods = (list: typeof before) => list.slice(0, before.length - 3).map((x) => x.periodStart).join();
        const earlier = (list: typeof before) => list.filter((x) => x.periodStart < result.fromPeriodStart).map((x) => `${x.date} ${x.planned}`).join();
        const first = after.find((x) => x.periodStart === result.fromPeriodStart)!;
        // Compared by hand: an `expect` for each of some 60,000 comparisons takes most of the time.
        const wrong = [
          starts.join() !== [...new Set(starts)].sort().join() && 'one version per period, in order',
          new Set(next.versions.map((v) => v.version)).size !== starts.length && 'every version has its own number',
          periods(after) !== periods(before) && 'no payment lost or doubled',
          first.date < fromDate && 'not before the change',
          Object.entries(asked).some(([field, value]) => field !== 'fromDate' && first.version[field as 'amount'] !== value) && 'the payment of the change carries everything that was entered',
          earlier(after) !== earlier(before) && 'nothing before the change moves',
        ].filter(Boolean);
        if (wrong.length > 0) expect({ wrong, p, asked, today, versions: next.versions }).toBeNull();
        p = next;
      }
    }
    // Only arithmetic, about 2 seconds: the usual 5 are too few on a busy machine.
  }, 30_000);

  it('a read from a later day gives the same payments as a read from the start', () => {
    for (const repeat of ['ONCE', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY'] as const)
      for (const coversMonth of repeat === 'MONTHLY' ? (['SAME', 'BEFORE'] as const) : (['SAME'] as const))
        for (const startDate of ['2020-01-31', '2024-02-29', '2025-11-17']) {
          const p = plan({ repeat, coversMonth, startDate, payDay: ['MONTHLY', 'QUARTERLY', 'YEARLY'].includes(repeat) ? 31 : null });
          for (const from of ['2019-05-05', '2024-02-29', '2026-01-01', '2026-03-31', '2027-12-15']) {
            const wanted = (list: ReturnType<typeof paymentsUntil>) => list.filter((x) => x.date >= from || x.covers.to >= from);
            expect(wanted(paymentsUntil(p, '2028-02-01', from))).toEqual(wanted(paymentsUntil(p, '2028-02-01')));
          }
        }
    const old = paymentsUntil(plan({ repeat: 'WEEKLY', payDay: null, startDate: '2000-01-01' }), '2026-02-01', '2026-01-01');
    expect(old.length).toBeLessThan(10);
  });
});
