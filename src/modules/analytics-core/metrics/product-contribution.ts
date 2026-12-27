/**
 * The one rule for when a product-level profit may be shown (AHM-185, 04.7).
 *
 * Profit needs every cost. When even one sold unit has no known cost, contribution is Unknown (null) and the coverage
 * is reported beside it. The earlier rule showed a profit once 80% of units had a cost, which counted the other 20%
 * as free, so a guessed profit looked like a measured one. The Money statement never did that, so neither does this.
 */
export const REQUIRED_COST_COVERAGE = 1;

/** True when the share of units with a known cost is high enough to show a profit. */
export const costCoverageIsComplete = (coverage: number) => coverage >= REQUIRED_COST_COVERAGE;

/** Why an amount is null. When more than one applies, the first in this order is the one given (docs/ORDER_DISCOUNTS.md, docs/SALES_WITHOUT_TAX.md). */
export type UnknownReason = 'RECALCULATING' | 'TAX_NOT_READ' | 'UNREADABLE_LINES' | 'MISSING_COST';
export type UnknownReasons = Partial<Record<'productRevenue' | 'refunds' | 'netProductRevenue' | 'cogs' | 'contributionBeforeAds' | 'marginPct', UnknownReason>>;

/** What a product-level aggregate needs for its profit: the display revenue and the sums from the canonical line rows. */
export interface ProductEconomicsAggregate {
  /** Null when a line cannot be read; never a partial sum. */
  productRevenue: number | null;
  refunds: number | null;
  rawCogs: number;
  costCoveredUnits: number;
  costRelevantUnits: number;
  factRevenueNet: number;
  revenueUnknownLines: number;
  /** Lines whose value or refund cannot be read. Always 0 while the store's `order-discount-net` switch is off. */
  unknownRevenueLines?: number;
  /** Of those, the lines that are only unknown because their tax is not read. Always 0 while the store counts sales with tax. */
  taxNotReadLines?: number;
  /** Lines with no current canonical row: not built yet, or built before a cost change or a switch of the line rule. */
  recalculatingLines?: number;
}

/**
 * The one place a product's contribution is worked out from the canonical line rows (AHM-241).
 *
 * Net revenue and COGS are sums of the same per-line figures the Money statement adds up. Contribution is known only when
 * every sold unit has a cost AND every line's net revenue is known; otherwise it is null and `unknownReasons` says why. When
 * a line has no current row yet (a sync, an override change, or a backfill is pending) it counts as not covered, never as free.
 */
export function productEconomics(row: ProductEconomicsAggregate) {
  const costCoverage = row.costRelevantUnits > 0 ? row.costCoveredUnits / row.costRelevantUnits : 0;
  const revenueKnown = row.revenueUnknownLines === 0;
  const readable = row.productRevenue !== null && row.refunds !== null;
  const cogs = costCoverageIsComplete(costCoverage) ? row.rawCogs : null;
  // The statement's own net revenue when it is fully known; otherwise the display estimate (clamped at zero), which never feeds a profit.
  const netProductRevenue = !readable ? null : revenueKnown ? row.factRevenueNet : Math.max(0, row.productRevenue! - row.refunds!);
  const contributionBeforeAds = cogs === null || !revenueKnown || netProductRevenue === null ? null : netProductRevenue - cogs;
  const recalculating = (row.recalculatingLines ?? 0) > 0;
  return {
    netProductRevenue,
    cogs,
    costCoverage,
    contributionBeforeAds,
    unknownRevenueLines: row.unknownRevenueLines ?? 0,
    recalculating,
    unknownReasons: unknownReasonsOf({
      productRevenue: row.productRevenue, refunds: row.refunds, netProductRevenue, cogs, contributionBeforeAds,
      sold: row.costRelevantUnits > 0, recalculating, unreadable: !readable || (!revenueKnown && !recalculating), taxNotRead: (row.taxNotReadLines ?? 0) > 0,
    }),
  };
}

/**
 * `productEconomics` with the units behind it. With a courier those are the units of the orders that count as sales
 * (docs/COURIER_PROFIT.md); a product with none yet earned nothing, which is known and not a missing cost.
 */
export function soldEconomics(row: ProductEconomicsAggregate & { soldUnits: number; refundedUnits: number; delivery?: { countedUnits: number; countedRefundedUnits: number; waitingUnits: number; notDeliveredUnits: number } }) {
  const economics = productEconomics(row);
  if (!row.delivery) return { netUnits: Math.max(0, row.soldUnits - row.refundedUnits), ...economics };
  const { countedRefundedUnits, ...delivery } = row.delivery;
  return {
    netUnits: Math.max(0, delivery.countedUnits - countedRefundedUnits),
    ...economics,
    ...(delivery.countedUnits === 0 ? { cogs: 0, costCoverage: 1, contributionBeforeAds: 0, unknownReasons: {} } : {}),
    delivery,
  };
}

/**
 * The reason beside each null amount. Revenue is read live, so only an unreadable line can hide it; profit also waits for the
 * stored rows. A product that sold nothing has no profit to explain, so nothing is given for it.
 */
export function unknownReasonsOf(input: {
  productRevenue: number | null; refunds: number | null; netProductRevenue: number | null; cogs: number | null; contributionBeforeAds: number | null;
  sold: boolean; recalculating: boolean; unreadable: boolean; taxNotRead?: boolean;
}): UnknownReasons {
  if (!input.sold) return {};
  const unread = input.taxNotRead ? ('TAX_NOT_READ' as const) : ('UNREADABLE_LINES' as const);
  const profit: UnknownReason = input.recalculating ? 'RECALCULATING' : input.unreadable ? unread : 'MISSING_COST';
  return {
    ...(input.productRevenue === null ? { productRevenue: unread } : {}),
    ...(input.refunds === null ? { refunds: unread } : {}),
    ...(input.netProductRevenue === null ? { netProductRevenue: unread } : {}),
    ...(input.cogs === null ? { cogs: profit } : {}),
    ...(input.contributionBeforeAds === null ? { contributionBeforeAds: profit } : {}),
  };
}

/**
 * The one definition of a product's margin (AHM-267): contribution before ads divided by net product revenue, as a percent.
 *
 * It is Unknown (null) whenever the contribution is Unknown, and when there is no net revenue to divide by. A product with a
 * missing cost never shows a margin, and never shows 0. A negative margin is real (a product that loses money) and is kept.
 */
export function productMarginPct(contributionBeforeAds: number | null, netProductRevenue: number | null): number | null {
  if (contributionBeforeAds === null || netProductRevenue === null || !(netProductRevenue > 0)) return null;
  return Math.round((contributionBeforeAds / netProductRevenue) * 10_000) / 100;
}

/** A product's metrics with its margin added. Only for the figure shown; period-over-period change is taken from the metrics without it. */
export function withMargin<T extends { contributionBeforeAds: number | null; netProductRevenue: number | null; unknownReasons?: UnknownReasons }>(metrics: T) {
  const reason = metrics.unknownReasons?.contributionBeforeAds;
  return {
    ...metrics,
    marginPct: productMarginPct(metrics.contributionBeforeAds, metrics.netProductRevenue),
    // The margin is unknown for the reason the profit is. With a known profit and no revenue there is nothing to divide by, and no reason.
    ...(metrics.unknownReasons ? { unknownReasons: reason ? { ...metrics.unknownReasons, marginPct: reason } : metrics.unknownReasons } : {}),
  };
}
