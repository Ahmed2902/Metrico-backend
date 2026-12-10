/**
 * Retention by acquiring campaign and the LTV-adjusted line (AHM-261, project 12). Pure: order facts in, aggregates out.
 *
 * A customer belongs to the paid campaign their verified FIRST order was credited to (the winning touch of Metrico's own
 * first-party attribution). Everything here is aggregate: no customer key, order id or per-person row leaves this file.
 *
 * Repeat behaviour is read at fixed horizons (30, 60 and 90 days after the first order) and only over customers whose first
 * order is old enough to have lived through the whole horizon, so a young campaign is never judged on customers who have not
 * had time to come back. A sample under the gate is "too small", never a guess. The LTV line never replaces the first-order
 * numbers: it is a second line beside them and never moves a threshold.
 */
import type { CustomerOrderFact, Sum, ValueState } from './customer-aggregates.js';
import { sumOf } from './customer-aggregates.js';

export const RETENTION_HORIZONS = [30, 60, 90] as const;
export const CAMPAIGN_RETENTION_CONFIG = {
  /** Matured customers a campaign needs at a horizon before its numbers are shown. */
  minCampaignCustomers: 30,
  /** Matured customers the store needs at a horizon before it is a baseline. */
  minStoreCustomers: 100,
  /** Days of orders read. Long enough for the 90-day horizon to have customers. */
  windowDays: 180,
} as const;

export type LtvState = 'READY' | 'NOT_CAPTURED' | 'TOO_SMALL';

export interface RetentionPoint {
  days: number;
  /** Customers whose first order is at least `days` old. */
  customers: number;
  repeatRate: number | null;
  firstOrderContributionPerCustomer: number | null;
  repeatContributionPerCustomer: number | null;
  /** KNOWN when every order in the sums has a known contribution. */
  contributionState: ValueState;
}

export interface CampaignRetention {
  /** `PROVIDER:platformCampaignId`. */
  campaign: string;
  customers: number;
  /** Customers first credited to the campaign in the last 30 days. */
  newCustomersLast30Days: number;
  /** Customers first credited to the campaign in the last 7 days. */
  newCustomersLast7Days: number;
  points: RetentionPoint[];
}

export interface RetentionRead {
  state: 'NOT_CAPTURED' | 'CAPTURED';
  today: string;
  store: { customers: number; points: RetentionPoint[] };
  campaigns: CampaignRetention[];
}

export interface LtvAdjusted {
  state: LtvState;
  /** The horizon the line is read at, or null when there is none. */
  horizonDays: number | null;
  customers: number;
  repeatRate: number | null;
  storeRepeatRate: number | null;
  /** Campaign repeat rate ÷ store repeat rate − 1. +0.31 means 31% more customers come back. Null without a store baseline. */
  repeatRateVsStore: number | null;
  firstOrderContributionPerCustomer: number | null;
  repeatContributionPerCustomer: number | null;
  /** The same, for every customer of the store at this horizon, so a gap can be priced. Null without a store baseline. */
  storeRepeatContributionPerCustomer: number | null;
  /** Customers first credited to the campaign in the last 30 days. */
  newCustomersLast30Days: number;
  contributionState: ValueState;
  acquisitionCostPerCustomer: number | null;
  /** Days until the campaign's customers have paid back what it cost to win them. Null when not reached inside the horizon or not known. */
  paybackDays: number | null;
  paybackState: 'WITHIN_HORIZON' | 'BEYOND_HORIZON' | 'UNKNOWN';
  note: string;
}

const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;
const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
const daysBetween = (from: string, to: string) => dayNumber(to) - dayNumber(from);
/** Per customer. A PARTIAL sum gives the known part (the point's contributionState says it is partial); an UNKNOWN sum gives null. */
const perCustomer = (sum: Sum, customers: number) => (customers > 0 && sum.state !== 'UNKNOWN' ? round((sum.amount ?? sum.knownAmount) / customers, 2) : null);

interface History {
  first: CustomerOrderFact;
  orders: CustomerOrderFact[];
}

function histories(facts: CustomerOrderFact[]): History[] {
  const byKey = new Map<string, CustomerOrderFact[]>();
  for (const f of facts) if (f.customerKey) byKey.set(f.customerKey, [...(byKey.get(f.customerKey) ?? []), f]);
  const out: History[] = [];
  for (const orders of byKey.values()) {
    const sorted = [...orders].sort((a, b) => a.date.localeCompare(b.date) || (a.customerOrderIndex ?? 99) - (b.customerOrderIndex ?? 99));
    const first = sorted.find((o) => o.customerOrderIndex === 1);
    if (first) out.push({ first, orders: sorted });
  }
  return out;
}

function pointsFor(members: History[], today: string): RetentionPoint[] {
  return RETENTION_HORIZONS.map((days) => {
    const matured = members.filter((m) => daysBetween(m.first.date, today) >= days);
    const repeatOrders = (m: History) => m.orders.filter((o) => o !== m.first && daysBetween(m.first.date, o.date) > 0 && daysBetween(m.first.date, o.date) <= days);
    const repeaters = matured.filter((m) => repeatOrders(m).length > 0).length;
    const first = sumOf(matured.map((m) => m.first.contribution));
    const repeat = sumOf(matured.flatMap((m) => repeatOrders(m).map((o) => o.contribution)));
    const state: ValueState = first.state === 'KNOWN' && repeat.state === 'KNOWN' ? 'KNOWN' : first.state === 'UNKNOWN' && matured.length > 0 ? 'UNKNOWN' : 'PARTIAL';
    return {
      days,
      customers: matured.length,
      repeatRate: matured.length > 0 ? round(repeaters / matured.length) : null,
      firstOrderContributionPerCustomer: perCustomer(first, matured.length),
      repeatContributionPerCustomer: perCustomer(repeat, matured.length),
      contributionState: state,
    };
  });
}

/** The store baseline and one retention line per campaign. NOT_CAPTURED when no order carries a customer: nothing is shown then. */
export function buildRetention(facts: CustomerOrderFact[], today: string): RetentionRead {
  if (!facts.some((f) => f.customerKey !== null)) return { state: 'NOT_CAPTURED', today, store: { customers: 0, points: [] }, campaigns: [] };
  const all = histories(facts);
  const byCampaign = new Map<string, History[]>();
  for (const h of all) if (h.first.campaign) byCampaign.set(h.first.campaign, [...(byCampaign.get(h.first.campaign) ?? []), h]);
  const campaigns: CampaignRetention[] = [...byCampaign.entries()]
    .map(([campaign, members]) => ({
      campaign,
      customers: members.length,
      newCustomersLast30Days: members.filter((m) => daysBetween(m.first.date, today) <= 30).length,
      newCustomersLast7Days: members.filter((m) => daysBetween(m.first.date, today) <= 7).length,
      points: pointsFor(members, today),
    }))
    .sort((a, b) => b.customers - a.customers || a.campaign.localeCompare(b.campaign));
  return { state: 'CAPTURED', today, store: { customers: all.length, points: pointsFor(all, today) }, campaigns };
}

const NOT_READY = (state: LtvState, note: string, customers = 0): LtvAdjusted => ({
  state, horizonDays: null, customers, repeatRate: null, storeRepeatRate: null, repeatRateVsStore: null, firstOrderContributionPerCustomer: null, repeatContributionPerCustomer: null, storeRepeatContributionPerCustomer: null, newCustomersLast30Days: 0,
  contributionState: 'UNKNOWN', acquisitionCostPerCustomer: null, paybackDays: null, paybackState: 'UNKNOWN', note,
});

/**
 * The second line beside a campaign's first-order break-even: what its customers do after the first order. `spend` and
 * `newCustomers` are the campaign's spend and first-time customers credited to it over the same recent period, so the cost of
 * winning one customer can be set against what that customer brings back. Headline ROAS and thresholds are untouched.
 */
export function ltvAdjusted(read: RetentionRead, campaign: string, acquisition: { spend: number | null; newCustomers: number | null }, config = CAMPAIGN_RETENTION_CONFIG): LtvAdjusted {
  if (read.state === 'NOT_CAPTURED') return NOT_READY('NOT_CAPTURED', 'Customer identity is not being collected yet, so no customer numbers can be tied to this campaign.');
  const line = read.campaigns.find((c) => c.campaign === campaign);
  const usable = line ? [...line.points].reverse().find((p) => p.customers >= config.minCampaignCustomers && p.repeatRate !== null) : undefined;
  if (!line || !usable) return NOT_READY('TOO_SMALL', `Fewer than ${config.minCampaignCustomers} customers first credited to this campaign are old enough to judge, so nothing is shown.`, line?.customers ?? 0);

  const store = read.store.points.find((p) => p.days === usable.days);
  const storeRate = store && store.customers >= config.minStoreCustomers ? store.repeatRate : null;
  const cac = acquisition.spend !== null && acquisition.newCustomers !== null && acquisition.newCustomers > 0 ? round(acquisition.spend / acquisition.newCustomers, 2) : null;

  // Cumulative contribution per customer at each point: the first order, then what repeat orders added by that day.
  const first = usable.firstOrderContributionPerCustomer;
  let paybackDays: number | null = null;
  let paybackState: LtvAdjusted['paybackState'] = 'UNKNOWN';
  if (cac !== null && first !== null) {
    const curve: Array<[number, number]> = [[0, first]];
    for (const p of line.points) if (p.days <= usable.days && p.repeatContributionPerCustomer !== null) curve.push([p.days, first + p.repeatContributionPerCustomer]);
    let hit: number | null = null;
    for (let i = 0; i < curve.length && hit === null; i++) {
      const [d, v] = curve[i]!;
      if (v >= cac) {
        const prev = curve[i - 1];
        hit = i === 0 || !prev ? 0 : Math.round(prev[0] + ((cac - prev[1]) / (v - prev[1])) * (d - prev[0]));
      }
    }
    paybackDays = hit;
    paybackState = hit === null ? 'BEYOND_HORIZON' : 'WITHIN_HORIZON';
  }
  const vs = storeRate !== null && storeRate > 0 && usable.repeatRate !== null ? round(usable.repeatRate / storeRate - 1) : null;
  return {
    state: 'READY',
    horizonDays: usable.days,
    customers: usable.customers,
    repeatRate: usable.repeatRate,
    storeRepeatRate: storeRate,
    repeatRateVsStore: vs,
    firstOrderContributionPerCustomer: first,
    repeatContributionPerCustomer: usable.repeatContributionPerCustomer,
    storeRepeatContributionPerCustomer: storeRate !== null ? (store?.repeatContributionPerCustomer ?? null) : null,
    newCustomersLast30Days: line.newCustomersLast30Days,
    contributionState: usable.contributionState,
    acquisitionCostPerCustomer: cac,
    paybackDays,
    paybackState,
    note: `Observed over ${usable.days} days for ${usable.customers} customers first credited to this campaign, not a forecast. It sits beside the first-order break-even and changes neither it nor any threshold.`,
  };
}
