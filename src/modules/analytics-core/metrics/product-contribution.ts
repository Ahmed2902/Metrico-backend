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
