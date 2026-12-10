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

/** What a product-level aggregate needs for its profit: the display revenue and the sums from the canonical line rows. */
export interface ProductEconomicsAggregate {
  productRevenue: number;
  refunds: number;
  rawCogs: number;
  costCoveredUnits: number;
  costRelevantUnits: number;
  factRevenueNet: number;
  revenueUnknownLines: number;
}

/**
 * The one place a product's contribution is worked out from the canonical line rows (AHM-241).
 *
 * Net revenue and COGS are sums of the same per-line figures the Money statement adds up. Contribution is known only when
 * every sold unit has a cost AND every line's net revenue is known; otherwise it is null and the coverage says why. When
 * a line has no current row yet (a sync, an override change, or a backfill is pending) it counts as not covered, never as free.
 */
export function productEconomics(row: ProductEconomicsAggregate) {
  const costCoverage = row.costRelevantUnits > 0 ? row.costCoveredUnits / row.costRelevantUnits : 0;
  const revenueKnown = row.revenueUnknownLines === 0;
  const cogs = costCoverageIsComplete(costCoverage) ? row.rawCogs : null;
  // The statement's own net revenue when it is fully known; otherwise the display estimate (clamped at zero), which never feeds a profit.
  const netProductRevenue = revenueKnown ? row.factRevenueNet : Math.max(0, row.productRevenue - row.refunds);
  return {
    netProductRevenue,
    cogs,
    costCoverage,
    contributionBeforeAds: cogs === null || !revenueKnown ? null : netProductRevenue - cogs,
  };
}
