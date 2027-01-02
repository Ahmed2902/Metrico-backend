import { alignSeries, buildMetric, unionMissing, type Metric, type MetricGoodWhen, type MetricMissing, type MetricState } from '../analytics-core/index.js';
import type { CourierCashDay } from './money-flow.js';
import type { Line, Statement } from './money-statement.js';
import { profitAndLossFigures, type PnlInput } from './profit-and-loss.js';

/** The Money lines a card can show, with which direction is good (AHM-315). */
const LINES: Array<{ key: string; goodWhen: MetricGoodWhen; pick: (s: Statement) => Line | undefined; shareOfRevenue: boolean }> = [
  { key: 'grossSales', goodWhen: 'up', pick: (s) => s.revenue.grossSales, shareOfRevenue: false },
  { key: 'refunds', goodWhen: 'down', pick: (s) => s.revenue.refunds, shareOfRevenue: true },
  { key: 'discounts', goodWhen: 'down', pick: (s) => s.revenue.discounts, shareOfRevenue: false },
  // Only on the statement of a store that counts sales without tax, so that the gross-to-net rows add up.
  { key: 'taxInPrices', goodWhen: 'down', pick: (s) => s.revenue.taxInPrices, shareOfRevenue: false },
  { key: 'netRevenue', goodWhen: 'up', pick: (s) => s.revenue.netRevenue, shareOfRevenue: true },
  { key: 'shippingCharged', goodWhen: 'up', pick: (s) => s.revenue.shippingCharged, shareOfRevenue: true },
  { key: 'cogs', goodWhen: 'down', pick: (s) => s.costs.cogs, shareOfRevenue: true },
  { key: 'shippingCost', goodWhen: 'down', pick: (s) => s.costs.shippingCost, shareOfRevenue: true },
  { key: 'paymentFees', goodWhen: 'down', pick: (s) => s.costs.paymentFees, shareOfRevenue: true },
  { key: 'returnLoss', goodWhen: 'down', pick: (s) => s.costs.returnLoss, shareOfRevenue: true },
  { key: 'otherCosts', goodWhen: 'down', pick: (s) => s.costs.otherCosts, shareOfRevenue: true },
  { key: 'adSpend', goodWhen: 'down', pick: (s) => s.adSpend, shareOfRevenue: true },
  // Only for a business that pays VAT on its ads and does not get it back.
  { key: 'adVat', goodWhen: 'down', pick: (s) => s.adVat, shareOfRevenue: true },
  { key: 'contributionAfterAds', goodWhen: 'up', pick: (s) => s.contributionAfterAds, shareOfRevenue: true },
  { key: 'fixedCosts', goodWhen: 'down', pick: (s) => s.fixedCosts, shareOfRevenue: true },
  { key: 'oneOffExpenses', goodWhen: 'down', pick: (s) => s.oneOffExpenses, shareOfRevenue: true },
  { key: 'netProfit', goodWhen: 'up', pick: (s) => s.netProfit, shareOfRevenue: true },
];

type Day = { from: string; statement: Statement };

const costLines = (s: Statement): Line[] => [s.costs.cogs, s.costs.shippingCost, s.costs.paymentFees, s.costs.otherCosts, s.adSpend, ...(s.adVat ? [s.adVat] : []), s.fixedCosts, s.oneOffExpenses];

/**
 * Total costs: every cost part except returned-parcel loss, which the screen keeps apart. One Unknown part makes the total
 * Unknown (never a smaller sum), so the parts always add up to it. The one place this sum is defined: the headline and each period use it.
 */
export function totalCostsOf(s: Statement): number | null {
  const amounts = costLines(s).map((line) => line.amount);
  return amounts.some((amount) => amount === null) ? null : amounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0);
}

/** What is known of a line: its amount, or the part that is read. Null when nothing is: a part of 0 says nothing. */
const knownPart = (line: Line | undefined): number | null => (!line ? null : (line.amount ?? (line.state === 'UNKNOWN' || line.knownAmount === 0 ? null : line.knownAmount)));

/** The known part of `totalCostsOf` when that is null. Null when it is known, and when no part of it is. */
export function knownTotalCostsOf(s: Statement): number | null {
  if (totalCostsOf(s) !== null) return null;
  return costLines(s).reduce((sum, line) => sum + line.knownAmount, 0) || null;
}

/** The profit and loss line behind each Money line. Ad spend is a line per channel there, and the expenses are the two below. */
const PNL_KEY: Record<string, string> = {
  grossSales: 'grossSales', discounts: 'discounts', refunds: 'refunds', taxInPrices: 'taxInPrices', netRevenue: 'netSales', shippingCharged: 'shippingCharged', cogs: 'productCosts',
  shippingCost: 'shippingCost', paymentFees: 'paymentFees', returnLoss: 'returnLosses', otherCosts: 'otherOrderCosts', adVat: 'adVat', contributionAfterAds: 'profitAfterAds',
  fixedCosts: 'expense:fixed', oneOffExpenses: 'expense:oneOff', netProfit: 'netProfit',
};

/** What each Money line lacks, as the profit and loss page says it: the same rule and the same codes. */
export function missingOfLines(
  input: Pick<PnlInput, 'total' | 'gaps' | 'truncated' | 'adsBlocked' | 'adChannels'> & { from: string; to: string; notConverted: { fixed: number; oneOff: number } },
): Map<string, MetricMissing[]> {
  const { total, notConverted } = input;
  const figures = profitAndLossFigures({
    ...input,
    month: input.to.slice(0, 7),
    groups: [
      { id: 'fixed', name: 'fixed', category: 'OTHER', amount: total.fixedCosts.amount, knownAmount: total.fixedCosts.knownAmount, notConverted: total.fixedCosts.state === 'KNOWN' ? 0 : notConverted.fixed },
      { id: 'oneOff', name: 'oneOff', category: 'OTHER', amount: total.oneOffExpenses.amount, knownAmount: total.oneOffExpenses.knownAmount, notConverted: total.oneOffExpenses.state === 'KNOWN' ? 0 : notConverted.oneOff },
    ],
    cashOnly: null,
    pendingReturnLoss: 0,
  });
  const byKey = new Map(figures.map((figure) => [figure.key, figure.missing]));
  return new Map([
    ...Object.entries(PNL_KEY).map(([key, pnl]) => [key, byKey.get(pnl) ?? []] as const),
    ['adSpend', unionMissing(...figures.filter((figure) => figure.key.startsWith('ads:')).map((figure) => figure.missing))] as const,
  ]);
}

/**
 * Every Money line in the one metric shape: value, previous period, change, daily series with the previous period
 * aligned by day, share of net revenue and sources. Built from the statements the Money read already computed, so no
 * new calculation. `previous` is null when the comparison was not asked for.
 *
 * `revenueState` is the state of the revenue lines (gross sales, refunds, net revenue): courier-confirmed only when every
 * counted order was confirmed by the courier, otherwise assumed (REV-02). Cost lines are measured.
 */
export function buildMoneyMetrics(input: {
  current: { total: Statement; days: Day[] };
  /** `hasData` is false when the previous period had no orders: its values are then null, not 0. */
  previous: { total: Statement; days: Day[]; hasData: boolean } | null;
  revenueState?: Extract<MetricState, 'COURIER_CONFIRMED' | 'ASSUMED'> | null;
  /** True when revenue is counted on delivered orders, so revenue per ad dollar is a delivered-orders ROAS. */
  deliveredBasis?: boolean;
  /** What each line lacks (`missingOfLines`). */
  missing?: ReadonlyMap<string, MetricMissing[]>;
}): Record<string, Metric> {
  const { current, previous } = input;
  const dates = current.days.map((d) => d.from);
  const previousDates = previous?.days.map((d) => d.from) ?? null;
  const revenue = current.total.revenue.netRevenue.amount;
  const lines = Object.fromEntries(
    LINES.flatMap(({ key, goodWhen, pick, shareOfRevenue }) => {
      const line = pick(current.total);
      if (!line) return [];
      const before = previous?.hasData ? (pick(previous.total) ?? null) : null;
      const series = alignSeries({
        dates,
        values: new Map(current.days.map((d) => [d.from, pick(d.statement)?.amount ?? null])),
        previousDates,
        previousValues: previous?.hasData ? new Map(previous.days.map((d) => [d.from, pick(d.statement)?.amount ?? null])) : null,
        known: new Map(current.days.map((d) => [d.from, knownPart(pick(d.statement))])),
        previousKnown: previous?.hasData ? new Map(previous.days.map((d) => [d.from, knownPart(pick(d.statement))])) : null,
      });
      const revenueLine = key === 'grossSales' || key === 'netRevenue' || key === 'refunds' || key === 'taxInPrices';
      return [[
        key,
        buildMetric({
          value: line.amount,
          knownValue: line.knownAmount,
          state: revenueLine && input.revenueState ? input.revenueState : 'MEASURED',
          previous: before?.amount ?? null,
          goodWhen,
          series,
          shareOf: shareOfRevenue ? revenue : null,
          sources: line.sources,
          coverage: line.coverage,
          missing: input.missing?.get(key),
        }),
      ] as const];
    }),
  );
  return { ...lines, ...derivedMetrics(input, dates, previousDates) };
}

type Reader = { line: (line: Line | undefined) => number | null; totalCosts: (s: Statement) => number | null };
/** The figure itself: null as soon as one part is not known. */
const EXACT: Reader = { line: (line) => line?.amount ?? null, totalCosts: totalCostsOf };
/** The same figure over what is known. Shown only where the exact one is null. */
const KNOWN: Reader = { line: knownPart, totalCosts: (s) => totalCostsOf(s) ?? knownTotalCostsOf(s) };

type Derived = (s: Statement, read: Reader) => number | null;
const COST_KEYS = ['cogs', 'shippingCost', 'paymentFees', 'otherCosts', 'adSpend', 'adVat', 'fixedCosts', 'oneOffExpenses'];

/** Profit per order, and revenue per ad dollar on delivered orders. Both are ratios of lines already on the statement. */
function derivedMetrics(
  input: Parameters<typeof buildMoneyMetrics>[0],
  dates: string[],
  previousDates: string[] | null,
): Record<string, Metric> {
  const { current, previous } = input;
  const roasOnDelivered: Derived = (s, read) => {
    const spend = read.line(s.adSpend);
    const revenue = read.line(s.revenue.netRevenue);
    return input.deliveredBasis && spend !== null && spend > 0 && revenue !== null ? revenue / spend : null;
  };
  const totalCostsShareOfSales: Derived = (s, read) => {
    const total = read.totalCosts(s);
    const net = read.line(s.revenue.netRevenue);
    return total !== null && net !== null && net > 0 ? (total / net) * 100 : null;
  };
  const perOrder = (pick: (s: Statement, read: Reader) => number | null): Derived => (s, read) => {
    const amount = pick(s, read);
    return s.orders > 0 && amount !== null ? amount / s.orders : null;
  };
  const totalCosts: Derived = (s, read) => read.totalCosts(s);
  /** `of`: the lines the figure is made of, so it lacks what they lack. */
  const build = (key: string, derived: Derived, goodWhen: MetricGoodWhen, state: MetricState | null, of: string[]) => {
    const byDay = (days: Day[], read: Reader) => new Map(days.map((d) => [d.from, derived(d.statement, read)]));
    const series = alignSeries({
      dates,
      values: byDay(current.days, EXACT),
      previousDates,
      previousValues: previous?.hasData ? byDay(previous.days, EXACT) : null,
      known: byDay(current.days, KNOWN),
      previousKnown: previous?.hasData ? byDay(previous.days, KNOWN) : null,
    });
    return [
      key,
      buildMetric({
        value: derived(current.total, EXACT),
        knownValue: derived(current.total, KNOWN),
        previous: previous?.hasData ? derived(previous.total, EXACT) : null,
        goodWhen,
        state: state ?? 'MEASURED',
        series,
        sources: ['SHOPIFY'],
        missing: unionMissing(...of.map((line) => input.missing?.get(line))),
      }),
    ] as const;
  };
  const linePerOrder = (key: string, line: string, pick: (s: Statement) => Line | undefined) => build(key, perOrder((s, read) => read.line(pick(s))), 'down', null, [line]);
  return Object.fromEntries([
    build('totalCosts', totalCosts, 'down', null, COST_KEYS),
    build('totalCostsShareOfSales', totalCostsShareOfSales, 'down', null, ['netRevenue', ...COST_KEYS]),
    build('costPerOrder', perOrder(totalCosts), 'down', null, COST_KEYS),
    linePerOrder('cogsPerOrder', 'cogs', (s) => s.costs.cogs),
    linePerOrder('adSpendPerOrder', 'adSpend', (s) => s.adSpend),
    ...(current.total.adVat ? [linePerOrder('adVatPerOrder', 'adVat', (s) => s.adVat)] : []),
    linePerOrder('shippingPerOrder', 'shippingCost', (s) => s.costs.shippingCost),
    linePerOrder('otherCostsPerOrder', 'otherCosts', (s) => s.costs.otherCosts),
    linePerOrder('paymentFeesPerOrder', 'paymentFees', (s) => s.costs.paymentFees),
    linePerOrder('fixedCostsPerOrder', 'fixedCosts', (s) => s.fixedCosts),
    linePerOrder('oneOffExpensesPerOrder', 'oneOffExpenses', (s) => s.oneOffExpenses),
    build('profitPerOrder', perOrder((s, read) => read.line(s.netProfit)), 'up', null, ['netProfit']),
    build('roasOnDelivered', roasOnDelivered, 'up', input.revenueState ?? null, ['netRevenue', 'adSpend']),
  ]);
}

/** The days of a period, as the courier closed them. `readFrom`: the first day the courier is known for; a day before it has no value. */
export interface CourierDays {
  dates: string[];
  byDay: ReadonlyMap<string, CourierCashDay>;
  readFrom: string | null;
}

/** The courier cash figures in the shared shape. Only built when a courier is connected; without one the cards show the connect-a-courier state. */
export function buildCourierMetrics(
  current: { codCollected: number; fees: number; delivered: number; returned: number; withoutAmount: number },
  previous: { codCollected: number; fees: number; delivered: number; returned: number } | null,
  days: { current: CourierDays; previous: CourierDays | null } | null = null,
): Record<string, Metric> {
  const closed = (c: { delivered: number; returned: number }) => c.delivered + c.returned;
  const share = (c: { delivered: number; returned: number }) => (closed(c) > 0 ? (c.delivered / closed(c)) * 100 : null);
  // A previous period with no closed shipments is null, never 0.
  const before = previous && closed(previous) > 0 ? previous : null;
  const coverage = { known: closed(current) - current.withoutAmount, total: closed(current) };
  const daily = (amount: (day: CourierCashDay) => number | null, lacks: (day: CourierCashDay) => number, empty: number | null) => {
    if (!days) return null;
    const read = (side: CourierDays | null, pick: (day: CourierCashDay | undefined) => number | null) =>
      side && new Map(side.dates.filter((date) => side.readFrom !== null && date >= side.readFrom).map((date) => [date, pick(side.byDay.get(date))]));
    // A parcel without an amount leaves its day partly known. A day on which nothing was closed brought nothing.
    const value = (day: CourierCashDay | undefined) => (day ? (lacks(day) > 0 ? null : amount(day)) : empty);
    const known = (day: CourierCashDay | undefined) => (day && lacks(day) > 0 ? amount(day) || null : null);
    const before = previous && closed(previous) > 0 ? days.previous : null;
    return alignSeries({
      dates: days.current.dates, values: read(days.current, value)!, known: read(days.current, known),
      previousDates: days.previous?.dates ?? null, previousValues: read(before, value), previousKnown: read(before, known),
    });
  };
  const lacking = (count: number): MetricMissing[] => (count > 0 ? [{ code: 'COURIER_AMOUNT', count, fixPath: null }] : []);
  const lacks = (pick: (day: CourierCashDay) => number) => lacking(days ? [...days.current.byDay.values()].reduce((sum, day) => sum + pick(day), 0) : 0);
  return {
    codCollected: buildMetric({
      value: closed(current) > 0 ? current.codCollected : null,
      previous: before?.codCollected ?? null,
      goodWhen: 'up',
      state: 'COURIER_CONFIRMED',
      sources: ['BOSTA'],
      coverage: closed(current) > 0 ? coverage : null,
      series: daily((day) => day.codCollected, (day) => day.codMissing, 0),
      missing: lacks((day) => day.codMissing),
    }),
    deliveredShare: buildMetric({
      value: share(current),
      previous: before ? share(before) : null,
      goodWhen: 'up',
      state: 'COURIER_CONFIRMED',
      sources: ['BOSTA'],
      series: daily(share, () => 0, null),
    }),
    courierFees: buildMetric({
      value: closed(current) > 0 ? current.fees : null,
      previous: before?.fees ?? null,
      goodWhen: 'down',
      state: 'COURIER_CONFIRMED',
      sources: ['BOSTA'],
      series: daily((day) => day.fees, (day) => day.feesMissing, 0),
      missing: lacks((day) => day.feesMissing),
    }),
  };
}
