/**
 * Customer aggregates (AHM-187, 05.1). Pure: no database, no clock, no customer personal data.
 *
 * A customer is only ever a store-scoped hash (`customerKey`). It never leaves this function: no output carries it.
 * Orders with no key are guest orders. They count in order totals and are left out of customer metrics and cohorts,
 * and their number is reported.
 *
 * Rules:
 *  - New or returning comes from Shopify's own `customerOrderIndex` on each order (1 is a first order). An order with
 *    no index is Unknown, never guessed from our partial history.
 *  - A customer is in a cohort only when their first order is verified: an order with index 1 is in the data we read.
 *    A customer whose first order is older than our history, or whose index is missing, is left out and counted.
 *  - A missing amount is null, never 0. A sum is `amount` only when every order in it is known; otherwise `amount` is
 *    null, `state` is PARTIAL (or UNKNOWN) and `knownAmount` adds what is known.
 *  - Months are store-local calendar months. A month that has not started yet is null, not 0.
 *  - Contribution is before ads and before return loss: ads and return loss are not tied to one order or one customer.
 */
export type ValueState = 'KNOWN' | 'PARTIAL' | 'UNKNOWN';

export interface CustomerOrderFact {
  orderId: string;
  /** Store-scoped hash of the Shopify customer id. Null for a guest order. Never returned. */
  customerKey: string | null;
  /** Store-local day, `YYYY-MM-DD`. */
  date: string;
  /** Shopify's count of this customer's orders up to and including this one. Null when Shopify did not say. */
  customerOrderIndex: number | null;
  /** Net revenue of the order after discounts and refunds, ex-tax. Null when not fully known. */
  netRevenue: number | null;
  /** Net revenue plus shipping charged, less product cost, shipping cost, payment fees and other costs. Null when not fully known. */
  contribution: number | null;
  /** First-touch attribution source, where Metrico kept one. */
  channel: string | null;
  firstProduct: { id: string; name: string } | null;
  /** True when the order has products but which one is the first cannot be decided. */
  firstProductUnknown?: boolean;
  /** The paid campaign the order was credited to, `PROVIDER:platformCampaignId`. Null for an organic or unattributed order. */
  campaign?: string | null;
}

export interface Sum {
  amount: number | null;
  knownAmount: number;
  state: ValueState;
  coverage: { known: number; total: number };
}

const round = (value: number, places = 6) => Math.round(value * 10 ** places) / 10 ** places;
const ratio = (n: number, d: number) => (d > 0 ? round(n / d, 4) : null);

export function sumOf(values: Array<number | null>): Sum {
  const known = values.filter((v): v is number => v !== null);
  const knownAmount = round(known.reduce((s, v) => s + v, 0), 2);
  const state: ValueState = values.length === 0 || known.length === values.length ? 'KNOWN' : known.length === 0 ? 'UNKNOWN' : 'PARTIAL';
  return { amount: state === 'KNOWN' ? knownAmount : null, knownAmount, state, coverage: { known: known.length, total: values.length } };
}

/** A sum divided by a count of customers or orders. Null unless the sum is fully known. */
const per = (sum: Sum, count: number): number | null => (sum.amount !== null && count > 0 ? round(sum.amount / count, 2) : null);

const monthOf = (date: string) => date.slice(0, 7);
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const index = y * 12 + (m - 1) + n;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}
const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
const daysBetween = (from: string, to: string) => dayNumber(to) - dayNumber(from);
const monthsBetween = (from: string, to: string) => {
  const [fy, fm] = from.split('-').map(Number) as [number, number];
  const [ty, tm] = to.split('-').map(Number) as [number, number];
  return (ty - fy) * 12 + (tm - fm);
};

export interface PeriodMetrics {
  range: { from: string; to: string };
  orders: number;
  guestOrders: number;
  newOrders: number;
  returningOrders: number;
  unknownOrders: number;
  customers: number;
  newCustomers: number;
  returningCustomers: number;
  unknownCustomers: number;
  /** Customers with 2 or more orders (in the period, or counted by Shopify) over customers. Null with no customers. */
  repeatRate: number | null;
  ordersPerCustomer: number | null;
  netRevenue: { total: Sum; new: Sum; returning: Sum; unknown: Sum };
  aov: { new: number | null; returning: number | null };
  /** Mean days from a customer's first to second order, for customers whose second order fell in the period. */
  daysToSecondOrder: { average: number | null; customers: number };
}

export function periodMetrics(facts: CustomerOrderFact[], range: { from: string; to: string }): PeriodMetrics {
  const inRange = facts.filter((f) => f.date >= range.from && f.date <= range.to);
  const kind = (f: CustomerOrderFact) => (f.customerOrderIndex === null ? 'unknown' : f.customerOrderIndex === 1 ? 'new' : 'returning');
  const revenue = (pick: 'new' | 'returning' | 'unknown' | 'all') => sumOf(inRange.filter((f) => pick === 'all' || kind(f) === pick).map((f) => f.netRevenue));
  const count = (k: 'new' | 'returning' | 'unknown') => inRange.filter((f) => kind(f) === k).length;

  const byCustomer = new Map<string, CustomerOrderFact[]>();
  for (const f of inRange) if (f.customerKey) byCustomer.set(f.customerKey, [...(byCustomer.get(f.customerKey) ?? []), f]);
  let newCustomers = 0;
  let returningCustomers = 0;
  let unknownCustomers = 0;
  let repeat = 0;
  for (const orders of byCustomer.values()) {
    const hasNew = orders.some((o) => o.customerOrderIndex === 1);
    const hasReturning = orders.some((o) => (o.customerOrderIndex ?? 0) > 1);
    if (hasNew) newCustomers += 1;
    else if (hasReturning) returningCustomers += 1;
    else unknownCustomers += 1;
    if (orders.length >= 2 || hasReturning) repeat += 1;
  }

  // Days to second order: both orders must be in the data we read.
  const gaps: number[] = [];
  const all = new Map<string, CustomerOrderFact[]>();
  for (const f of facts) if (f.customerKey) all.set(f.customerKey, [...(all.get(f.customerKey) ?? []), f]);
  for (const orders of all.values()) {
    const first = orders.find((o) => o.customerOrderIndex === 1);
    const second = orders.find((o) => o.customerOrderIndex === 2);
    if (first && second && second.date >= range.from && second.date <= range.to) gaps.push(Math.max(0, daysBetween(first.date, second.date)));
  }

  const newRevenue = revenue('new');
  const returningRevenue = revenue('returning');
  return {
    range,
    orders: inRange.length,
    guestOrders: inRange.filter((f) => f.customerKey === null).length,
    newOrders: count('new'),
    returningOrders: count('returning'),
    unknownOrders: count('unknown'),
    customers: byCustomer.size,
    newCustomers,
    returningCustomers,
    unknownCustomers,
    repeatRate: ratio(repeat, byCustomer.size),
    ordersPerCustomer: byCustomer.size > 0 ? round(inRange.filter((f) => f.customerKey).length / byCustomer.size, 4) : null,
    netRevenue: { total: revenue('all'), new: newRevenue, returning: returningRevenue, unknown: revenue('unknown') },
    aov: { new: per(newRevenue, count('new')), returning: per(returningRevenue, count('returning')) },
    daysToSecondOrder: { average: gaps.length > 0 ? round(gaps.reduce((s, g) => s + g, 0) / gaps.length, 1) : null, customers: gaps.length },
  };
}

export interface CohortMonth {
  /** Months after the first order, 0 to `maxMonths`. */
  month: number;
  /** False when the month has not started yet: the values are null, not 0. */
  reached: boolean;
  /** False for the current month, which is still filling. */
  complete: boolean;
  retention: number | null;
  /** Cumulative net revenue per customer in the cohort through this month. Null unless fully known. */
  revenuePerCustomer: number | null;
  contributionPerCustomer: number | null;
  /** Cumulative sums, with state and coverage. */
  revenue: Sum | null;
  contribution: Sum | null;
}
export interface Cohort {
  /** First-order month, `YYYY-MM`. */
  cohort: string;
  customers: number;
  /** Customers in the cohort with a second order in the data we read, and their share of the cohort. */
  boughtAgain: { customers: number; share: number | null };
  months: CohortMonth[];
}

interface CustomerHistory {
  key: string;
  first: CustomerOrderFact;
  orders: CustomerOrderFact[];
}

/** Customers whose first order is verified, with every order we read for them. */
function eligibleCustomers(facts: CustomerOrderFact[]) {
  const byKey = new Map<string, CustomerOrderFact[]>();
  for (const f of facts) if (f.customerKey) byKey.set(f.customerKey, [...(byKey.get(f.customerKey) ?? []), f]);
  const eligible: CustomerHistory[] = [];
  let unverifiedFirstOrder = 0;
  for (const [key, orders] of byKey) {
    const sorted = [...orders].sort((a, b) => a.date.localeCompare(b.date) || (a.customerOrderIndex ?? 99) - (b.customerOrderIndex ?? 99));
    const first = sorted.find((o) => o.customerOrderIndex === 1);
    if (!first) unverifiedFirstOrder += 1;
    else eligible.push({ key, first, orders: sorted });
  }
  return { eligible, unverifiedFirstOrder, keyedCustomers: byKey.size };
}

export function buildCohorts(facts: CustomerOrderFact[], opts: { today: string; maxMonths: number; firstCohort: string }): { cohorts: Cohort[]; unverifiedFirstOrder: number; keyedCustomers: number } {
  const { eligible, unverifiedFirstOrder, keyedCustomers } = eligibleCustomers(facts);
  const currentMonth = monthOf(opts.today);
  const groups = new Map<string, CustomerHistory[]>();
  for (const c of eligible) {
    const cohort = monthOf(c.first.date);
    if (cohort < opts.firstCohort) continue;
    groups.set(cohort, [...(groups.get(cohort) ?? []), c]);
  }
  const cohorts: Cohort[] = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([cohort, members]) => {
      const months: CohortMonth[] = [];
      for (let k = 0; k <= opts.maxMonths; k++) {
        const target = addMonths(cohort, k);
        if (target > currentMonth) {
          months.push({ month: k, reached: false, complete: false, retention: null, revenuePerCustomer: null, contributionPerCustomer: null, revenue: null, contribution: null });
          continue;
        }
        const through = members.flatMap((m) => m.orders.filter((o) => monthsBetween(cohort, monthOf(o.date)) <= k));
        const active = members.filter((m) => m.orders.some((o) => monthsBetween(cohort, monthOf(o.date)) === k)).length;
        const revenue = sumOf(through.map((o) => o.netRevenue));
        const contribution = sumOf(through.map((o) => o.contribution));
        months.push({
          month: k,
          reached: true,
          complete: target < currentMonth,
          retention: ratio(active, members.length),
          revenuePerCustomer: per(revenue, members.length),
          contributionPerCustomer: per(contribution, members.length),
          revenue,
          contribution,
        });
      }
      const again = members.filter((m) => m.orders.length >= 2).length;
      return { cohort, customers: members.length, boughtAgain: { customers: again, share: ratio(again, members.length) }, months };
    });
  return { cohorts, unverifiedFirstOrder, keyedCustomers };
}

export interface BreakdownGroup {
  /** Null for the one group whose attribute cannot be decided; `reason` then says why. */
  key: string | null;
  label: string;
  reason: 'UNREADABLE_LINES' | null;
  customers: number;
  repeatRate: number | null;
  revenuePerCustomer: number | null;
  contributionPerCustomer: number | null;
  revenue: Sum;
  contribution: Sum;
}
export const UNATTRIBUTED = 'UNATTRIBUTED';
export const NO_PRODUCT = 'NO_PRODUCT';

/** Customers grouped by an attribute of their first order. Largest groups first; the rest are counted, not listed. */
export function buildBreakdown(facts: CustomerOrderFact[], pick: (first: CustomerOrderFact) => Pick<BreakdownGroup, 'key' | 'label'>, opts: { firstCohort: string; limit: number }) {
  const { eligible } = eligibleCustomers(facts);
  const groups = new Map<string | null, { label: string; members: CustomerHistory[] }>();
  for (const c of eligible) {
    if (monthOf(c.first.date) < opts.firstCohort) continue;
    const { key, label } = pick(c.first);
    const group = groups.get(key) ?? { label, members: [] };
    group.members.push(c);
    groups.set(key, group);
  }
  const all: BreakdownGroup[] = [...groups.entries()].map(([key, { label, members }]) => {
    const orders = members.flatMap((m) => m.orders);
    const revenue = sumOf(orders.map((o) => o.netRevenue));
    const contribution = sumOf(orders.map((o) => o.contribution));
    return {
      key,
      label,
      reason: key === null ? ('UNREADABLE_LINES' as const) : null,
      customers: members.length,
      repeatRate: ratio(members.filter((m) => m.orders.length >= 2).length, members.length),
      revenuePerCustomer: per(revenue, members.length),
      contributionPerCustomer: per(contribution, members.length),
      revenue,
      contribution,
    };
  });
  all.sort((a, b) => b.customers - a.customers || (a.key ?? '').localeCompare(b.key ?? ''));
  return { groups: all.slice(0, opts.limit), otherGroups: Math.max(0, all.length - opts.limit) };
}

export const channelOf = (first: CustomerOrderFact) => (first.channel ? { key: first.channel, label: first.channel } : { key: UNATTRIBUTED, label: 'Not attributed' });
/** "No product" (the order has none) and "not known" (it has some, and a line cannot be read) are two different groups. */
export const productOf = (first: CustomerOrderFact): Pick<BreakdownGroup, 'key' | 'label'> =>
  first.firstProductUnknown ? { key: null, label: 'First product not known' } : (first.firstProduct ? { key: first.firstProduct.id, label: first.firstProduct.name } : { key: NO_PRODUCT, label: 'No product' });
