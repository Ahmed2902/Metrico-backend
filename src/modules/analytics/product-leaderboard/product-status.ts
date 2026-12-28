/**
 * Quick filters and extra columns of the Products list (AHM-310). Pure: a product's units, stock and contribution go in, its
 * tags and figures come out. Unknown stays Unknown with a reason, never 0.
 *
 *  - SELLING: units sold in the range.
 *  - STALLED: units sold in the period before, none in the range (the leaderboard reads both windows, so "before" is the comparison window).
 *  - NO_SALES: no units sold in the range or the period before (a catalog product that never sold; its zero sales are known).
 *  - LOW_STOCK / OUT_OF_STOCK: from the product stock forecast the Inventory findings use (AHM-258). Unknown without a trusted forecast.
 *  - HIGH_RETURN_RATE: the refunded share of units is above the store's own by this many points, on at least this many units.
 */
export const HIGH_RETURN_MARGIN_POINTS = 10;
export const HIGH_RETURN_MIN_UNITS = 5;

export type ProductTag = 'SELLING' | 'STALLED' | 'LOW_STOCK' | 'OUT_OF_STOCK' | 'HIGH_RETURN_RATE' | 'NO_SALES';
export const PRODUCT_FILTERS = ['ALL', 'SELLING', 'STALLED', 'LOW_STOCK', 'HIGH_RETURN_RATE', 'NO_SALES'] as const;
export type ProductFilter = (typeof PRODUCT_FILTERS)[number];

export interface ProductTagInput {
  soldUnits: number;
  refundedUnits: number;
  comparisonSoldUnits: number;
  stock: { available: number | null; atRisk: boolean; state: 'KNOWN' | 'UNKNOWN' } | null;
}

/** Share of units refunded, in percent. Null when nothing was sold: there is no rate to show. */
export function returnRatePct(soldUnits: number, refundedUnits: number): number | null {
  return soldUnits > 0 ? Math.round((refundedUnits / soldUnits) * 1000) / 10 : null;
}

/** Break-even ROAS from the product's contribution before ads per 1 of revenue, raised by VAT on ads the business does not get back (`adCost`). Null when the contribution is Unknown or not above 0. */
export function breakEvenRoas(contributionRatio: number | null, adCost = 1): number | null {
  return contributionRatio !== null && contributionRatio > 0 ? Math.round((adCost / contributionRatio) * 100) / 100 : null;
}

export function productTags(input: ProductTagInput, storeReturnRatePct: number | null): ProductTag[] {
  const tags: ProductTag[] = [];
  if (input.soldUnits > 0) tags.push('SELLING');
  else if (input.comparisonSoldUnits > 0) tags.push('STALLED');
  else tags.push('NO_SALES');
  if (input.stock?.state === 'KNOWN') {
    if (input.stock.available !== null && input.stock.available <= 0) tags.push('OUT_OF_STOCK');
    else if (input.stock.atRisk) tags.push('LOW_STOCK');
  }
  const rate = returnRatePct(input.soldUnits, input.refundedUnits);
  if (rate !== null && storeReturnRatePct !== null && input.soldUnits >= HIGH_RETURN_MIN_UNITS && rate > storeReturnRatePct + HIGH_RETURN_MARGIN_POINTS) {
    tags.push('HIGH_RETURN_RATE');
  }
  return tags;
}

export type ProductAdviceCode = 'RESTOCK' | 'RESTOCK_SOON' | 'CHECK_RETURNS' | 'REVIEW_STALLED';

/** One plain next step per product, from its tags alone (no probability, no money). The first that applies wins. */
export function productAdvice(tags: readonly ProductTag[]): ProductAdviceCode | null {
  if (tags.includes('OUT_OF_STOCK')) return 'RESTOCK';
  if (tags.includes('LOW_STOCK')) return 'RESTOCK_SOON';
  if (tags.includes('HIGH_RETURN_RATE')) return 'CHECK_RETURNS';
  if (tags.includes('STALLED')) return 'REVIEW_STALLED';
  return null;
}

export function matchesFilter(tags: readonly ProductTag[], filter: ProductFilter): boolean {
  if (filter === 'ALL') return true;
  if (filter === 'LOW_STOCK') return tags.includes('LOW_STOCK') || tags.includes('OUT_OF_STOCK');
  return tags.includes(filter);
}

export function filterCounts(allTags: ReadonlyArray<readonly ProductTag[]>): Record<ProductFilter, number> {
  return Object.fromEntries(PRODUCT_FILTERS.map((filter) => [filter, allTags.filter((tags) => matchesFilter(tags, filter)).length])) as Record<ProductFilter, number>;
}
