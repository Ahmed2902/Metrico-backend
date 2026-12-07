import { describe, expect, it } from 'vitest';

import {
  addMonths,
  buildBreakdown,
  buildCohorts,
  channelOf,
  periodMetrics,
  sumOf,
  type CustomerOrderFact,
} from '../../../src/modules/customers/customer-aggregates.js';

let n = 0;
const fact = (customerKey: string | null, date: string, customerOrderIndex: number | null, netRevenue: number | null, contribution: number | null, channel: string | null = null): CustomerOrderFact => ({
  orderId: `o${++n}`,
  customerKey,
  date,
  customerOrderIndex,
  netRevenue,
  contribution,
  channel,
  firstProduct: null,
});

// A fixture with known answers. Today is 2026-06-15.
const TODAY = '2026-06-15';
const FACTS: CustomerOrderFact[] = [
  fact('A', '2026-01-10', 1, 100, 40, 'meta'),
  fact('A', '2026-02-20', 2, 200, 80),
  fact('A', '2026-04-05', 3, 50, 20),
  fact('B', '2026-01-20', 1, 150, 60, 'meta'),
  fact('C', '2026-02-03', 1, 120, 50, 'google'),
  fact('C', '2026-02-25', 2, 80, 30),
  fact('D', '2026-03-01', 2, 90, 35), // first order is older than our history
  fact('E', '2026-03-10', null, 40, 10), // Shopify gave no index
  fact(null, '2026-03-15', 1, 60, 20), // guest
  fact('H', '2026-02-10', 1, null, null),
  fact('H', '2026-05-01', 2, 70, 25),
];

describe('sums never hide an unknown', () => {
  it('is known only when every part is', () => {
    expect(sumOf([1, 2])).toMatchObject({ amount: 3, state: 'KNOWN' });
    expect(sumOf([1, null])).toMatchObject({ amount: null, knownAmount: 1, state: 'PARTIAL', coverage: { known: 1, total: 2 } });
    expect(sumOf([null])).toMatchObject({ amount: null, state: 'UNKNOWN' });
    expect(sumOf([])).toMatchObject({ amount: 0, state: 'KNOWN' });
  });
  it('adds months across a year', () => {
    expect(addMonths('2026-11', 3)).toBe('2027-02');
    expect(addMonths('2026-01', 12)).toBe('2027-01');
  });
});

describe('period metrics (February 2026)', () => {
  const m = periodMetrics(FACTS, { from: '2026-02-01', to: '2026-02-28' });

  it('counts orders and customers by new and returning', () => {
    expect(m).toMatchObject({ orders: 4, guestOrders: 0, newOrders: 2, returningOrders: 2, unknownOrders: 0, customers: 3, newCustomers: 2, returningCustomers: 1, unknownCustomers: 0 });
  });
  it('computes the repeat rate and orders per customer', () => {
    // A (returning) and C (two orders) repeat; H does not.
    expect(m.repeatRate).toBeCloseTo(2 / 3, 3);
    expect(m.ordersPerCustomer).toBeCloseTo(4 / 3, 3);
  });
  it('keeps revenue Unknown where one order has no figure, and AOV with it', () => {
    expect(m.netRevenue.returning).toMatchObject({ amount: 280, state: 'KNOWN' });
    expect(m.netRevenue.new).toMatchObject({ amount: null, knownAmount: 120, state: 'PARTIAL' });
    expect(m.netRevenue.total).toMatchObject({ amount: null, knownAmount: 400 });
    expect(m.aov).toEqual({ new: null, returning: 140 });
  });
  it('averages days from first to second order for second orders in the period', () => {
    // A: Jan 10 to Feb 20 is 41 days. C: Feb 3 to Feb 25 is 22 days.
    expect(m.daysToSecondOrder).toEqual({ average: 31.5, customers: 2 });
  });
});

describe('guest orders and unknown index', () => {
  it('shows guest orders and leaves them out of customer metrics', () => {
    const m = periodMetrics(FACTS, { from: '2026-03-01', to: '2026-03-31' });
    // D (returning), E (no index) and one guest order.
    expect(m).toMatchObject({ orders: 3, guestOrders: 1, customers: 2, returningCustomers: 1, unknownCustomers: 1, unknownOrders: 1, newOrders: 1 });
    expect(m.ordersPerCustomer).toBe(1);
  });
});

describe('cohorts', () => {
  const { cohorts, unverifiedFirstOrder, keyedCustomers } = buildCohorts(FACTS, { today: TODAY, maxMonths: 12, firstCohort: '2026-01' });
  const jan = cohorts.find((c) => c.cohort === '2026-01')!;
  const feb = cohorts.find((c) => c.cohort === '2026-02')!;

  it('leaves out customers whose first order is not verified, and says how many', () => {
    expect(keyedCustomers).toBe(6); // A B C D E H
    expect(unverifiedFirstOrder).toBe(2); // D (index 2 first seen) and E (no index)
    expect(cohorts.map((c) => c.cohort)).toEqual(['2026-01', '2026-02']);
  });

  it('January: retention and cumulative revenue and contribution per customer', () => {
    expect(jan.customers).toBe(2);
    const at = (k: number) => jan.months[k]!;
    expect(at(0)).toMatchObject({ retention: 1, revenuePerCustomer: 125, contributionPerCustomer: 50 });
    expect(at(1)).toMatchObject({ retention: 0.5, revenuePerCustomer: 225, contributionPerCustomer: 90 });
    expect(at(2)).toMatchObject({ retention: 0, revenuePerCustomer: 225 });
    expect(at(3)).toMatchObject({ retention: 0.5, revenuePerCustomer: 250, contributionPerCustomer: 100 });
  });

  it('marks the current month incomplete and later months as not reached (null, not 0)', () => {
    expect(jan.months[5]).toMatchObject({ reached: true, complete: false, retention: 0 });
    expect(jan.months[6]).toMatchObject({ reached: false, retention: null, revenuePerCustomer: null, revenue: null });
    expect(jan.months).toHaveLength(13);
  });

  it('February: a customer with an unknown order makes the cohort sum partial, not zero', () => {
    expect(feb.customers).toBe(2);
    expect(feb.months[0]).toMatchObject({ retention: 1, revenuePerCustomer: null });
    expect(feb.months[0]!.revenue).toMatchObject({ amount: null, knownAmount: 200, state: 'PARTIAL' });
    // H's second order in May (month 3) is the only one then.
    expect(feb.months[3]).toMatchObject({ retention: 0.5 });
  });

  it('starts at the first cohort asked for', () => {
    expect(buildCohorts(FACTS, { today: TODAY, maxMonths: 12, firstCohort: '2026-02' }).cohorts.map((c) => c.cohort)).toEqual(['2026-02']);
  });
});

describe('breakdown by first-order channel', () => {
  it('groups verified customers by how they first arrived', () => {
    const { groups, otherGroups } = buildBreakdown(FACTS, channelOf, { firstCohort: '2026-01', limit: 10 });
    expect(otherGroups).toBe(0);
    const meta = groups.find((g) => g.key === 'meta')!;
    expect(meta).toMatchObject({ customers: 2, repeatRate: 0.5, revenuePerCustomer: 250, contributionPerCustomer: 100 });
    expect(groups.find((g) => g.key === 'google')).toMatchObject({ customers: 1, repeatRate: 1, revenuePerCustomer: 200 });
    expect(groups.find((g) => g.key === 'UNATTRIBUTED')).toMatchObject({ customers: 1, label: 'Not attributed' });
  });
  it('lists the largest groups and counts the rest', () => {
    const { groups, otherGroups } = buildBreakdown(FACTS, channelOf, { firstCohort: '2026-01', limit: 1 });
    expect(groups.map((g) => g.key)).toEqual(['meta']);
    expect(otherGroups).toBe(2);
  });
});

describe('privacy', () => {
  it('never returns a customer key', () => {
    const out = JSON.stringify({
      period: periodMetrics(FACTS, { from: '2026-01-01', to: '2026-06-15' }),
      cohorts: buildCohorts(FACTS, { today: TODAY, maxMonths: 12, firstCohort: '2026-01' }),
      channel: buildBreakdown(FACTS, channelOf, { firstCohort: '2026-01', limit: 10 }),
    });
    for (const key of ['"A"', '"B"', '"C"', '"D"', '"H"']) expect(out).not.toContain(key);
    expect(out).not.toContain('customerKey');
  });
});
