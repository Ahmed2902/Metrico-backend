import { addDateDays } from '../../lib/store-dates.js';
import { sumOf, type CustomerOrderFact, type PeriodMetrics, type Sum } from './customer-aggregates.js';

/**
 * The Customers summary cards (AHM-261, AHM-187): sales and profit per customer, what a new customer cost, and the ratio
 * between them. Pure. No customer key leaves it. Unknown stays null, never 0.
 *
 * Inputs for profit and ad spend come from the Money statement for the same dates, so the ratio here and the figures on
 * Money use the same numbers. Customer values count only orders that carry a customer (guest orders have no customer).
 */
export interface MoneyInput {
  /** Ad spend for the period, null when Unknown (a channel could not be read). */
  adSpend: number | null;
  /** Net profit for the period from the Money statement, null when Unknown. */
  netProfit: number | null;
}

export interface PairValue {
  value: number | null;
  previous: number | null;
  change: { absolute: number; percent: number | null } | null;
}

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const div = (n: number | null, d: number | null, places = 2) => (n !== null && d !== null && d > 0 ? round(n / d, places) : null);

export function pair(value: number | null, previous: number | null | undefined): PairValue {
  const prev = previous ?? null;
  const change = value !== null && prev !== null ? { absolute: round(value - prev), percent: prev !== 0 ? round(((value - prev) / Math.abs(prev)) * 100, 1) : null } : null;
  return { value, previous: prev, change };
}

function keyedFacts(facts: CustomerOrderFact[], range: { from: string; to: string }) {
  return facts.filter((f) => f.customerKey !== null && f.date >= range.from && f.date <= range.to);
}

function figures(facts: CustomerOrderFact[], metrics: PeriodMetrics, money: MoneyInput | null) {
  const keyed = keyedFacts(facts, metrics.range);
  const revenue: Sum = sumOf(keyed.map((f) => f.netRevenue));
  const contribution: Sum = sumOf(keyed.map((f) => f.contribution));
  const customers = metrics.customers;
  const salesPerCustomer = div(revenue.amount, customers);
  const contributionPerCustomer = div(contribution.amount, customers);
  const profitPerCustomer = money ? div(money.netProfit, customers) : null;
  const costPerNewCustomer = money ? div(money.adSpend, metrics.newCustomers) : null;
  const ratio = contributionPerCustomer !== null && costPerNewCustomer !== null && costPerNewCustomer > 0 ? round(contributionPerCustomer / costPerNewCustomer) : null;
  return { contributionCoverage: contribution.coverage, customers, newCustomers: metrics.newCustomers, salesPerCustomer, contributionPerCustomer, profitPerCustomer, costPerNewCustomer, ratio, ordersPerCustomer: metrics.ordersPerCustomer, repeatRate: metrics.repeatRate };
}

/**
 * Net revenue per day for new and returning orders, one point for every day of the range, so two ranges line up day by day. A day
 * without orders is 0. A day whose orders all lack Shopify's order count is null: nobody knows whose they were. Keys carry the word
 * sales so a viewer's money scrub nulls them.
 */
function dailySeries(facts: CustomerOrderFact[], range: { from: string; to: string }) {
  const days = new Map<string, { new: Array<number | null>; returning: Array<number | null>; unknown: number }>();
  for (let date = range.from; date <= range.to; date = addDateDays(date, 1)) days.set(date, { new: [], returning: [], unknown: 0 });
  for (const f of facts) {
    const day = days.get(f.date);
    if (!day) continue;
    if (f.customerOrderIndex === null) day.unknown += 1;
    else (f.customerOrderIndex === 1 ? day.new : day.returning).push(f.netRevenue);
  }
  return [...days.entries()].map(([date, d]) => {
    const none = d.unknown > 0 && d.new.length + d.returning.length === 0 ? null : 0;
    return { date, newSales: d.new.length ? sumOf(d.new).amount : none, returningSales: d.returning.length ? sumOf(d.returning).amount : none };
  });
}

export function customerSummary(input: { facts: CustomerOrderFact[]; current: PeriodMetrics; previous: PeriodMetrics | null; currentMoney: MoneyInput | null; previousMoney: MoneyInput | null }) {
  const cur = figures(input.facts, input.current, input.currentMoney);
  const prev = input.previous ? figures(input.facts, input.previous, input.previousMoney) : null;
  const split = (m: PeriodMetrics) => {
    const known = m.newCustomers + m.returningCustomers;
    return { newCustomers: m.newCustomers, returningCustomers: m.returningCustomers, unknownCustomers: m.unknownCustomers, newShare: div(m.newCustomers, known, 4), returningShare: div(m.returningCustomers, known, 4) };
  };
  return {
    customers: pair(cur.customers, prev?.customers),
    newCustomers: pair(cur.newCustomers, prev?.newCustomers),
    salesPerCustomer: pair(cur.salesPerCustomer, prev?.salesPerCustomer),
    ordersPerCustomer: pair(cur.ordersPerCustomer, prev?.ordersPerCustomer),
    contributionPerCustomer: pair(cur.contributionPerCustomer, prev?.contributionPerCustomer),
    /** Orders with a customer whose contribution is known, out of all of them: why the ratio is Unknown when it is. */
    contributionCoverage: cur.contributionCoverage,
    profitPerCustomer: pair(cur.profitPerCustomer, prev?.profitPerCustomer),
    costPerNewCustomer: pair(cur.costPerNewCustomer, prev?.costPerNewCustomer),
    costRatio: pair(cur.ratio, prev?.ratio),
    repeatRate: pair(cur.repeatRate, prev?.repeatRate),
    repeatSplit: { current: split(input.current), previous: input.previous ? split(input.previous) : null },
    newSales: pair(input.current.netRevenue.new.amount, input.previous?.netRevenue.new.amount),
    returningSales: pair(input.current.netRevenue.returning.amount, input.previous?.netRevenue.returning.amount),
    series: { current: dailySeries(input.facts, input.current.range), previous: input.previous ? dailySeries(input.facts, input.previous.range) : null },
    basis: {
      salesPerCustomer: 'Net revenue of orders that carry a customer, divided by those customers.',
      profitPerCustomer: 'Net profit from the Money statement for the same dates, divided by customers.',
      costPerNewCustomer: 'Ad spend from the Money statement for the same dates, divided by first-time customers. Unknown when a channel could not be read.',
      costRatio: 'Contribution per customer (before ads) divided by what a new customer cost. Unknown when either is Unknown.',
    },
  };
}
