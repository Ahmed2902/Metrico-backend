/**
 * Money in & out statement (AHM-184, 04.6). Pure: no database, no clock, no FX.
 *
 * Every line is `{ amount, knownAmount, state, coverage, sources, notes }`:
 *  - `knownAmount` is the sum of the parts that are known, always a number.
 *  - `amount` equals `knownAmount` only when every part is known (`state` KNOWN). Otherwise it is `null`: a missing
 *    input is Unknown, never zero, and it lowers `coverage`.
 *  - Derived lines (net revenue, contribution, net profit) are exact sums of the lines above them, so the statement adds up
 *    exactly: `netProfit = netRevenue + shippingCharged - cogs - shippingCost - paymentFees - returnLoss - otherCosts
 *    - adSpend - adVat - fixedCosts - oneOffExpenses`, on known amounts and on totals.
 *  - Amounts are in one currency (the store's). Nothing here converts.
 * Orders are dated by their creation day in the store timezone (cohort basis): a refund reduces the day the order was
 * placed, so a past day's figures can fall when a refund arrives. Return loss is dated by the day it was confirmed.
 */
import { addDateDays, startOfReportingWeek } from '../../lib/store-dates.js';
import type { AdVatRates } from '../costs/index.js';

export type ValueState = 'KNOWN' | 'PARTIAL' | 'UNKNOWN';
export type GroupBy = 'day' | 'week' | 'month';
export const AD_PROVIDERS = ['META', 'TIKTOK', 'GOOGLE_ADS'] as const;
export type AdProvider = (typeof AD_PROVIDERS)[number];

const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

/** A sum of known parts, with how many parts there were and how many of them were known. */
export interface Measure {
  amount: number;
  known: number;
  total: number;
}
export const measure = (amount = 0, known = 0, total = 0): Measure => ({ amount, known, total });
const add = (a: Measure, b: Measure): Measure => ({ amount: round(a.amount + b.amount), known: a.known + b.known, total: a.total + b.total });
/** A single known value. */
export const knownValue = (amount: number): Measure => ({ amount, known: 1, total: 1 });
/** A single value that could not be worked out. */
export const unknownValue = (): Measure => ({ amount: 0, known: 0, total: 1 });

export interface OrderMoney {
  /** Creation day in the store timezone, `YYYY-MM-DD`. */
  date: string;
  grossSales: Measure;
  discounts: Measure;
  refunds: Measure;
  /**
   * Both only for a store that counts sales without the tax inside prices (docs/SALES_WITHOUT_TAX.md): the tax still inside the
   * product prices, and all tax the customer paid, shipping and tax on top included. The second is information, never subtracted.
   */
  taxInPrices?: Measure;
  taxCollected?: Measure;
  shippingCharged: Measure;
  shippingCost: Measure;
  shippingSource: string;
  cogsUnit: Measure;
  cogsCustom: Measure;
  paymentFeesActual: Measure;
  paymentFeesEstimated: Measure;
  /** The courier's cash-on-delivery fee, already inside `paymentFeesActual` (AHM-274). Absent on rows built before it was tracked. */
  codFee?: Measure;
  /** Custom costs outside COGS, by category. `unknown` counts items that could not be priced. */
  otherCosts: Record<string, number>;
  otherCostsUnknown: number;
  otherCostsTotal: number;
  /** The parcel never reached the customer: its costs count and it is not a sale. */
  notDelivered?: true;
}

export interface DayMoney {
  date: string;
  /** Ad spend in the store currency per provider. `unavailable` counts accounts in another currency without an exchange rate that day (left out, never summed). */
  adSpend: Array<{ provider: AdProvider; amount: number; unavailable: number }>;
  fixed: number;
  oneOff: number;
  /** Return loss recognised on this day (confirmed that day). */
  returnLoss: number;
  returnLossPending: number;
  /** Charges that could not be converted to the store currency, counted on the day (one-offs) or month start (fixed). */
  fixedUnavailable: number;
  oneOffUnavailable: number;
  /** Payments of expenses that could not be converted and cover this day, by key: one payment counts once, whatever days are added. */
  expensesUnavailable?: { fixed: readonly string[]; oneOff: readonly string[] };
  /** Returned orders whose return loss is not worked out yet (not inspected, or a component without evidence). */
  returnLossUnknown: number;
}

export interface Line {
  amount: number | null;
  knownAmount: number;
  state: ValueState;
  coverage: { known: number; total: number } | null;
  sources: string[];
  notes: string[];
}

const ZERO_LINE = (): Line => ({ amount: 0, knownAmount: 0, state: 'KNOWN', coverage: null, sources: [], notes: [] });

function lineOf(m: Measure, sources: string[] = [], notes: string[] = []): Line {
  const state: ValueState = m.total === 0 || m.known === m.total ? 'KNOWN' : m.known === 0 ? 'UNKNOWN' : 'PARTIAL';
  const knownAmount = round(m.amount);
  return {
    amount: state === 'KNOWN' ? knownAmount : null,
    knownAmount,
    state,
    coverage: { known: m.known, total: m.total },
    sources,
    notes,
  };
}

/** A line made of other lines: exact signed sum of its parts. KNOWN only when every part is. */
function derive(parts: Array<{ line: Line; sign: 1 | -1 }>, sources: string[] = []): Line {
  const knownAmount = round(parts.reduce((s, p) => s + p.sign * p.line.knownAmount, 0));
  const states = parts.map((p) => p.line.state);
  const state: ValueState = states.every((s) => s === 'KNOWN') ? 'KNOWN' : states.every((s) => s === 'UNKNOWN') ? 'UNKNOWN' : 'PARTIAL';
  const totals = parts.reduce((t, p) => ({ known: t.known + (p.line.state === 'KNOWN' ? 1 : 0), total: t.total + 1 }), { known: 0, total: 0 });
  return { amount: state === 'KNOWN' ? knownAmount : null, knownAmount, state, coverage: totals, sources, notes: [] };
}

export interface Statement {
  /** Sales. An order the customer never received is not one. */
  orders: number;
  /** "All VAT customers paid, shipping included": on products and shipping, inside prices or on top, less what refunds gave back. Beside the statement: no other line uses it. */
  taxCollected?: Line;
  revenue: {
    grossSales: Line;
    discounts: Line;
    refunds: Line;
    /** "VAT collected from customers" inside product prices: grossSales - discounts - refunds - taxInPrices = netRevenue. Only for a store that counts sales without tax. */
    taxInPrices?: Line;
    netRevenue: Line;
    shippingCharged: Line;
  };
  costs: {
    cogs: Line & { components: { unit: Line; custom: Line } };
    shippingCost: Line;
    paymentFees: Line & { components: { actual: Line; estimated: Line } };
    returnLoss: Line & { pendingAmount: number };
    otherCosts: Line & { byCategory: Record<string, number> };
  };
  shippingProfitLoss: Line;
  contributionBeforeAds: Line;
  adSpend: Line & { byChannel: Record<AdProvider, Line & { connection: ChannelConnection }> };
  /** VAT on the ad bills, for a business that does not get it back and said the rate (docs/VAT.md). Never part of `adSpend`, so ROAS stays on what the platforms report. */
  adVat?: Line;
  contributionAfterAds: Line;
  fixedCosts: Line;
  oneOffExpenses: Line;
  netProfit: Line;
}

interface Accumulator {
  orders: number;
  gross: Measure;
  discounts: Measure;
  refunds: Measure;
  taxInPrices: Measure;
  taxCollected: Measure;
  shippingCharged: Measure;
  shippingCost: Measure;
  shippingSources: Set<string>;
  cogsUnit: Measure;
  cogsCustom: Measure;
  feesActual: Measure;
  feesEstimated: Measure;
  other: Record<string, number>;
  otherUnknown: number;
  otherTotal: number;
  returnLoss: number;
  returnLossPending: number;
  returnLossUnknown: number;
  ads: Record<AdProvider, Measure>;
  adsSeen: Record<AdProvider, boolean>;
  adVat: Measure;
  fixed: number;
  fixedUnknown: number;
  oneOff: number;
  oneOffUnknown: number;
  expensesUnknown: { fixed: Set<string>; oneOff: Set<string> };
  days: number;
}

const emptyAccumulator = (): Accumulator => ({
  orders: 0,
  gross: measure(),
  discounts: measure(),
  refunds: measure(),
  taxInPrices: measure(),
  taxCollected: measure(),
  shippingCharged: measure(),
  shippingCost: measure(),
  shippingSources: new Set(),
  cogsUnit: measure(),
  cogsCustom: measure(),
  feesActual: measure(),
  feesEstimated: measure(),
  other: {},
  otherUnknown: 0,
  otherTotal: 0,
  returnLoss: 0,
  returnLossPending: 0,
  returnLossUnknown: 0,
  ads: { META: measure(), TIKTOK: measure(), GOOGLE_ADS: measure() },
  adsSeen: { META: false, TIKTOK: false, GOOGLE_ADS: false },
  adVat: measure(),
  fixed: 0,
  fixedUnknown: 0,
  oneOff: 0,
  oneOffUnknown: 0,
  expensesUnknown: { fixed: new Set(), oneOff: new Set() },
  days: 0,
});

function accumulate(into: Accumulator, orders: OrderMoney[], days: DayMoney[], adVat: AdVatRates | null) {
  for (const o of orders) {
    if (!o.notDelivered) into.orders += 1;
    into.gross = add(into.gross, o.grossSales);
    into.discounts = add(into.discounts, o.discounts);
    into.refunds = add(into.refunds, o.refunds);
    if (o.taxInPrices) into.taxInPrices = add(into.taxInPrices, o.taxInPrices);
    if (o.taxCollected) into.taxCollected = add(into.taxCollected, o.taxCollected);
    into.shippingCharged = add(into.shippingCharged, o.shippingCharged);
    into.shippingCost = add(into.shippingCost, o.shippingCost);
    into.shippingSources.add(o.shippingSource);
    into.cogsUnit = add(into.cogsUnit, o.cogsUnit);
    into.cogsCustom = add(into.cogsCustom, o.cogsCustom);
    into.feesActual = add(into.feesActual, o.paymentFeesActual);
    into.feesEstimated = add(into.feesEstimated, o.paymentFeesEstimated);
    for (const [category, amount] of Object.entries(o.otherCosts)) into.other[category] = round((into.other[category] ?? 0) + amount);
    into.otherUnknown += o.otherCostsUnknown;
    into.otherTotal += o.otherCostsTotal;
  }
  for (const d of days) {
    into.days += 1;
    into.returnLoss = round(into.returnLoss + d.returnLoss);
    into.returnLossPending = round(into.returnLossPending + d.returnLossPending);
    into.returnLossUnknown += d.returnLossUnknown;
    into.fixed = round(into.fixed + d.fixed);
    into.oneOff = round(into.oneOff + d.oneOff);
    into.fixedUnknown += d.fixedUnavailable;
    into.oneOffUnknown += d.oneOffUnavailable;
    for (const key of d.expensesUnavailable?.fixed ?? []) into.expensesUnknown.fixed.add(key);
    for (const key of d.expensesUnavailable?.oneOff ?? []) into.expensesUnknown.oneOff.add(key);
    for (const a of d.adSpend) {
      into.adsSeen[a.provider] = true;
      // The in-store-currency spend is one known item; each account in another currency without a rate is one unknown item.
      into.ads[a.provider] = add(into.ads[a.provider], { amount: a.amount, known: 1, total: 1 + a.unavailable });
      const percent = adVat?.get(a.provider);
      if (percent) into.adVat = add(into.adVat, { amount: round((a.amount * percent) / 100), known: 1, total: 1 + a.unavailable });
    }
  }
}

/**
 * Whether an ad channel has an account connected. `UNKNOWN` when the caller could not say (a plan that must pick a
 * channel first, or an older caller). A channel that is `NOT_CONNECTED` still shows a spend line of zero, which is
 * "nothing to count", not "no spend"; read `connection` to tell the two apart.
 */
export type ChannelConnection = 'CONNECTED' | 'NOT_CONNECTED' | 'UNKNOWN';

function statementOf(acc: Accumulator, noAdChannels: boolean, connected?: readonly string[] | null, withoutTax = false, withAdVat = false): Statement {
  const grossSales = lineOf(acc.gross, ['SHOPIFY_ORDER_LINES']);
  const discounts = lineOf(acc.discounts, ['SHOPIFY_ORDER_LINES']);
  const refunds = lineOf(acc.refunds, ['SHOPIFY_REFUND_LINES']);
  const taxInPrices = withoutTax ? lineOf(acc.taxInPrices, ['SHOPIFY_TAX_LINES']) : null;
  const netRevenue = derive(
    [
      { line: grossSales, sign: 1 },
      { line: discounts, sign: -1 },
      { line: refunds, sign: -1 },
      ...(taxInPrices ? [{ line: taxInPrices, sign: -1 as const }] : []),
    ],
    ['SHOPIFY_ORDER_LINES', 'SHOPIFY_REFUND_LINES'],
  );
  const shippingCharged = lineOf(acc.shippingCharged, ['SHOPIFY_SHIPPING_CHARGE']);
  const shippingCost = lineOf(acc.shippingCost, [...acc.shippingSources].sort());

  const unit = lineOf(acc.cogsUnit, ['SHOPIFY_COST', 'MANUAL_COST']);
  const custom = lineOf(acc.cogsCustom, ['CUSTOM_COST_ITEM']);
  const cogsLine = lineOf(add(acc.cogsUnit, acc.cogsCustom), ['SHOPIFY_COST', 'MANUAL_COST', 'CUSTOM_COST_ITEM']);
  const cogs = { ...cogsLine, components: { unit, custom } };

  const actual = lineOf(acc.feesActual, ['SHOPIFY_PAYMENTS', 'PAYMENT_GATEWAYS']);
  const estimated = lineOf(acc.feesEstimated, ['MERCHANT_RULE']);
  // Order-level unknowns live on the combined measure, not on the two splits: an order whose fee is unknown is on neither.
  const feesTotalMeasure = add(acc.feesActual, acc.feesEstimated);
  const feesLine = lineOf(feesTotalMeasure, ['SHOPIFY_PAYMENTS', 'PAYMENT_GATEWAYS', 'MERCHANT_RULE']);
  const paymentFees = { ...feesLine, components: { actual, estimated } };

  const returnLossLine: Line = {
    amount: acc.returnLossUnknown === 0 ? acc.returnLoss : null,
    knownAmount: acc.returnLoss,
    state: acc.returnLossUnknown === 0 ? 'KNOWN' : 'PARTIAL',
    coverage: null,
    sources: ['RETURN_LOSS_COSTS'],
    notes: acc.returnLossUnknown > 0 ? [`${acc.returnLossUnknown} returned order(s) have no return-loss figure yet`] : [],
  };
  const returnLoss = { ...returnLossLine, pendingAmount: acc.returnLossPending };

  const otherLine: Line = {
    amount: acc.otherUnknown === 0 ? round(Object.values(acc.other).reduce((s, v) => s + v, 0)) : null,
    knownAmount: round(Object.values(acc.other).reduce((s, v) => s + v, 0)),
    state: acc.otherUnknown === 0 ? 'KNOWN' : acc.otherTotal - acc.otherUnknown > 0 ? 'PARTIAL' : 'UNKNOWN',
    coverage: { known: acc.otherTotal - acc.otherUnknown, total: acc.otherTotal },
    sources: ['CUSTOM_COST_ITEM'],
    notes: [],
  };
  const otherCosts = { ...otherLine, byCategory: acc.other };

  const shippingProfitLoss = derive(
    [
      { line: shippingCharged, sign: 1 },
      { line: shippingCost, sign: -1 },
    ],
    [...acc.shippingSources].sort(),
  );

  const contributionBeforeAds = derive(
    [
      { line: netRevenue, sign: 1 },
      { line: shippingCharged, sign: 1 },
      { line: cogs, sign: -1 },
      { line: shippingCost, sign: -1 },
      { line: paymentFees, sign: -1 },
      { line: returnLoss, sign: -1 },
      { line: otherCosts, sign: -1 },
    ],
    ['DERIVED'],
  );

  const connectionOf = (p: AdProvider): ChannelConnection => (connected ? (connected.includes(p) ? 'CONNECTED' : 'NOT_CONNECTED') : 'UNKNOWN');
  const channelLines = Object.fromEntries(
    AD_PROVIDERS.map((p) => [
      p,
      {
        ...(acc.adsSeen[p] || acc.ads[p].total > 0 ? lineOf(acc.ads[p], [`${p}_ADS`]) : { ...ZERO_LINE(), sources: [`${p}_ADS`], notes: ['No spend rows in this period'] }),
        connection: connectionOf(p),
      },
    ]),
  ) as Record<AdProvider, Line & { connection: ChannelConnection }>;
  const adTotal = AD_PROVIDERS.reduce((m, p) => add(m, acc.ads[p]), measure());
  const adLine = lineOf(adTotal, AD_PROVIDERS.map((p) => `${p}_ADS`), noAdChannels ? ['NO_AD_CHANNEL_CONNECTED'] : []);
  const adSpend = { ...adLine, byChannel: channelLines };
  const adVat = withAdVat ? lineOf(acc.adVat, ['MERCHANT_RULE']) : null;

  const contributionAfterAds = derive(
    [
      { line: contributionBeforeAds, sign: 1 },
      { line: adSpend, sign: -1 },
      ...(adVat ? [{ line: adVat, sign: -1 as const }] : []),
    ],
    ['DERIVED'],
  );

  const chargeLine = (amount: number, unavailable: number, source: string, what: string): Line => ({
    amount: unavailable === 0 ? amount : null,
    knownAmount: amount,
    state: unavailable === 0 ? 'KNOWN' : 'PARTIAL',
    coverage: null,
    sources: [source],
    notes: unavailable > 0 ? [`${unavailable} ${what} could not be converted to the store currency`] : [],
  });
  const fixedCosts = chargeLine(acc.fixed, acc.fixedUnknown + acc.expensesUnknown.fixed.size, 'FIXED_COST', 'fixed charge(s)');
  const oneOffExpenses = chargeLine(acc.oneOff, acc.oneOffUnknown + acc.expensesUnknown.oneOff.size, 'ONE_OFF_EXPENSE', 'expense(s)');

  const netProfit = derive(
    [
      { line: contributionAfterAds, sign: 1 },
      { line: fixedCosts, sign: -1 },
      { line: oneOffExpenses, sign: -1 },
    ],
    ['DERIVED'],
  );

  return {
    orders: acc.orders,
    ...(withoutTax ? { taxCollected: lineOf(acc.taxCollected, ['SHOPIFY_ORDER_TAX']) } : {}),
    revenue: { grossSales, discounts, refunds, ...(taxInPrices ? { taxInPrices } : {}), netRevenue, shippingCharged },
    costs: { cogs, shippingCost, paymentFees, returnLoss, otherCosts },
    shippingProfitLoss,
    contributionBeforeAds,
    adSpend,
    ...(adVat ? { adVat } : {}),
    contributionAfterAds,
    fixedCosts,
    oneOffExpenses,
    netProfit,
  };
}

// --- grouping -----------------------------------------------------------------------------------------------------

export function bucketKey(date: string, groupBy: GroupBy): string {
  if (groupBy === 'day') return date;
  if (groupBy === 'month') return `${date.slice(0, 7)}-01`;
  return startOfReportingWeek(date);
}

export interface BuildInput {
  from: string;
  to: string;
  groupBy: GroupBy;
  orders: OrderMoney[];
  days: DayMoney[];
  /** True when no ad channel is connected: ad spend is then a known zero with a note, not Unknown. */
  noAdChannels: boolean;
  /** The ad channels that have an account connected, when the caller knows; it fills `byChannel[x].connection`. */
  connectedChannels?: readonly string[] | null;
  /** The store counts sales without the tax inside prices: the statement then has `taxInPrices` and `taxCollected`. */
  withoutTax?: boolean;
  /** VAT per ad platform that is a cost of this business (`adVatCostRates`): the statement then has `adVat`. */
  adVat?: AdVatRates | null;
}

export interface BucketStatement {
  /** First and last store-local day the bucket covers inside the requested range. */
  from: string;
  to: string;
  statement: Statement;
}

export function buildMoneyStatement(input: BuildInput): { buckets: BucketStatement[]; total: Statement } {
  const groups = new Map<string, { from: string; to: string; acc: Accumulator }>();
  for (let d = input.from; d <= input.to; d = addDateDays(d, 1)) {
    const key = bucketKey(d, input.groupBy);
    const g = groups.get(key);
    if (g) g.to = d;
    else groups.set(key, { from: d, to: d, acc: emptyAccumulator() });
  }
  const total = emptyAccumulator();
  const inRange = (date: string) => date >= input.from && date <= input.to;
  const ordersByKey = new Map<string, OrderMoney[]>();
  for (const o of input.orders) {
    if (!inRange(o.date)) continue;
    const key = bucketKey(o.date, input.groupBy);
    ordersByKey.set(key, [...(ordersByKey.get(key) ?? []), o]);
  }
  const daysByKey = new Map<string, DayMoney[]>();
  for (const d of input.days) {
    if (!inRange(d.date)) continue;
    const key = bucketKey(d.date, input.groupBy);
    daysByKey.set(key, [...(daysByKey.get(key) ?? []), d]);
  }
  for (const [key, g] of groups) {
    const orders = ordersByKey.get(key) ?? [];
    const days = daysByKey.get(key) ?? [];
    accumulate(g.acc, orders, days, input.adVat ?? null);
    accumulate(total, orders, days, input.adVat ?? null);
  }
  return {
    buckets: [...groups.values()].map((g) => ({ from: g.from, to: g.to, statement: statementOf(g.acc, input.noAdChannels, input.connectedChannels, input.withoutTax, Boolean(input.adVat)) })),
    total: statementOf(total, input.noAdChannels, input.connectedChannels, input.withoutTax, Boolean(input.adVat)),
  };
}

/** What 1 of reported ad spend costs the business: more than 1 with VAT it does not get back. Break-even rises by it. */
export function adCostFactor(s: Pick<Statement, 'adSpend' | 'adVat'>): number {
  if (!s.adVat || s.adSpend.knownAmount <= 0) return 1;
  return 1 + s.adVat.knownAmount / s.adSpend.knownAmount;
}

/** Change of one line against the comparison period. Null when either side is not fully known. */
export function lineChange(current: Line, previous: Line): { absolute: number; percent: number | null } | null {
  if (current.amount === null || previous.amount === null) return null;
  const absolute = round(current.amount - previous.amount);
  return { absolute, percent: previous.amount === 0 ? null : round((absolute / Math.abs(previous.amount)) * 100) };
}
