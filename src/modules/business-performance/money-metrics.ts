import { alignSeries, buildMetric, type Metric, type MetricGoodWhen, type MetricState } from '../analytics-core/index.js';
import type { Line, Statement } from './money-statement.js';

/** The Money lines a card can show, with which direction is good (AHM-315). */
const LINES: Array<{ key: string; goodWhen: MetricGoodWhen; pick: (s: Statement) => Line | undefined; shareOfRevenue: boolean }> = [
  { key: 'grossSales', goodWhen: 'up', pick: (s) => s.revenue.grossSales, shareOfRevenue: false },
  { key: 'refunds', goodWhen: 'down', pick: (s) => s.revenue.refunds, shareOfRevenue: true },
  { key: 'discounts', goodWhen: 'down', pick: (s) => s.revenue.discounts, shareOfRevenue: false },
  // Only on the statement of a store that counts sales without tax, so that the gross-to-net rows add up.
  { key: 'taxInPrices', goodWhen: 'down', pick: (s) => s.revenue.taxInPrices, shareOfRevenue: false },
  { key: 'netRevenue', goodWhen: 'up', pick: (s) => s.revenue.netRevenue, shareOfRevenue: false },
  { key: 'shippingCharged', goodWhen: 'up', pick: (s) => s.revenue.shippingCharged, shareOfRevenue: false },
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

/**
 * Total costs: every cost part except returned-parcel loss, which the screen keeps apart. One Unknown part makes the total
 * Unknown (never a smaller sum), so the parts always add up to it. The one place this sum is defined: the headline and each period use it.
 */
export function totalCostsOf(s: Statement): number | null {
  const amounts = [s.costs.cogs, s.costs.shippingCost, s.costs.paymentFees, s.costs.otherCosts, s.adSpend, ...(s.adVat ? [s.adVat] : []), s.fixedCosts, s.oneOffExpenses].map((line) => line.amount);
  return amounts.some((amount) => amount === null) ? null : amounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0);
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
        }),
      ] as const];
    }),
  );
  return { ...lines, ...derivedMetrics(input, dates, previousDates) };
}

type Derived = { value: (s: Statement) => number | null };

/** Profit per order, and revenue per ad dollar on delivered orders. Both are ratios of lines already on the statement. */
function derivedMetrics(
  input: Parameters<typeof buildMoneyMetrics>[0],
  dates: string[],
  previousDates: string[] | null,
): Record<string, Metric> {
  const { current, previous } = input;
  const profitPerOrder: Derived = {
    value: (s) => (s.orders > 0 && s.netProfit.amount !== null ? s.netProfit.amount / s.orders : null),
  };
  const roasOnDelivered: Derived = {
    value: (s) => {
      const spend = s.adSpend.amount;
      const revenue = s.revenue.netRevenue.amount;
      return input.deliveredBasis && spend !== null && spend > 0 && revenue !== null ? revenue / spend : null;
    },
  };
  const build = (key: string, derived: Derived, goodWhen: MetricGoodWhen, state: MetricState | null, sources: string[]) => {
    const series = alignSeries({
      dates,
      values: new Map(current.days.map((d) => [d.from, derived.value(d.statement)])),
      previousDates,
      previousValues: previous?.hasData ? new Map(previous.days.map((d) => [d.from, derived.value(d.statement)])) : null,
    });
    return [
      key,
      buildMetric({
        value: derived.value(current.total),
        previous: previous?.hasData ? derived.value(previous.total) : null,
        goodWhen,
        state: state ?? 'MEASURED',
        series,
        sources,
      }),
    ] as const;
  };
  const totalCosts: Derived = { value: totalCostsOf };
  const totalCostsShareOfSales: Derived = {
    value: (s) => {
      const total = totalCostsOf(s);
      const net = s.revenue.netRevenue.amount;
      return total !== null && net !== null && net > 0 ? (total / net) * 100 : null;
    },
  };
  const perOrder = (pick: (s: Statement) => number | null): Derived => ({
    value: (s) => {
      const amount = pick(s);
      return s.orders > 0 && amount !== null ? amount / s.orders : null;
    },
  });
  return Object.fromEntries([
    build('totalCosts', totalCosts, 'down', null, ['SHOPIFY']),
    build('totalCostsShareOfSales', totalCostsShareOfSales, 'down', null, ['SHOPIFY']),
    build('costPerOrder', perOrder(totalCostsOf), 'down', null, ['SHOPIFY']),
    build('cogsPerOrder', perOrder((s) => s.costs.cogs.amount), 'down', null, ['SHOPIFY']),
    build('adSpendPerOrder', perOrder((s) => s.adSpend.amount), 'down', null, ['SHOPIFY']),
    ...(current.total.adVat ? [build('adVatPerOrder', perOrder((s) => s.adVat?.amount ?? null), 'down', null, ['SHOPIFY'])] : []),
    build('shippingPerOrder', perOrder((s) => s.costs.shippingCost.amount), 'down', null, ['SHOPIFY']),
    build('otherCostsPerOrder', perOrder((s) => s.costs.otherCosts.amount), 'down', null, ['SHOPIFY']),
    build('paymentFeesPerOrder', perOrder((s) => s.costs.paymentFees.amount), 'down', null, ['SHOPIFY']),
    build('fixedCostsPerOrder', perOrder((s) => s.fixedCosts.amount), 'down', null, ['SHOPIFY']),
    build('oneOffExpensesPerOrder', perOrder((s) => s.oneOffExpenses.amount), 'down', null, ['SHOPIFY']),
    build('profitPerOrder', profitPerOrder, 'up', null, ['SHOPIFY']),
    build('roasOnDelivered', roasOnDelivered, 'up', input.revenueState ?? null, ['SHOPIFY']),
  ]);
}

/** The courier cash figures in the shared shape. Only built when a courier is connected; without one the cards show the connect-a-courier state. */
export function buildCourierMetrics(
  current: { codCollected: number; fees: number; delivered: number; returned: number; withoutAmount: number },
  previous: { codCollected: number; fees: number; delivered: number; returned: number } | null,
): Record<string, Metric> {
  const closed = (c: { delivered: number; returned: number }) => c.delivered + c.returned;
  const share = (c: { delivered: number; returned: number }) => (closed(c) > 0 ? (c.delivered / closed(c)) * 100 : null);
  // A previous period with no closed shipments is null, never 0.
  const before = previous && closed(previous) > 0 ? previous : null;
  const coverage = { known: closed(current) - current.withoutAmount, total: closed(current) };
  return {
    codCollected: buildMetric({
      value: closed(current) > 0 ? current.codCollected : null,
      previous: before?.codCollected ?? null,
      goodWhen: 'up',
      state: 'COURIER_CONFIRMED',
      sources: ['BOSTA'],
      coverage: closed(current) > 0 ? coverage : null,
    }),
    deliveredShare: buildMetric({
      value: share(current),
      previous: before ? share(before) : null,
      goodWhen: 'up',
      state: 'COURIER_CONFIRMED',
      sources: ['BOSTA'],
    }),
    courierFees: buildMetric({
      value: closed(current) > 0 ? current.fees : null,
      previous: before?.fees ?? null,
      goodWhen: 'down',
      state: 'COURIER_CONFIRMED',
      sources: ['BOSTA'],
    }),
  };
}
