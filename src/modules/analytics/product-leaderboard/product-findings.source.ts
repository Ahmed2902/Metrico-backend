import type { FindingDraftSource } from '../../intelligence/index.js';
import { productFindingDrafts, type ProductFindingRow } from './product-findings.js';
import { productLeaderboardService, type ProductLeaderboardService } from './product-leaderboard.service.js';

/** The last 30 complete days against the 30 before, as the Products list opens. */
export const PRODUCT_FINDINGS_DAYS = 30;

/** Raises product findings from the same rows the Products list shows. A failed read throws, so the last good findings stay in place. */
export function createProductFindingSource(leaderboard: Pick<ProductLeaderboardService, 'read'> = productLeaderboardService): FindingDraftSource {
  return async (storeId, now) => {
    const read = await leaderboard.read(storeId, { days: PRODUCT_FINDINGS_DAYS, limit: Number.MAX_SAFE_INTEGER, images: false }, now);
    // Sales, costs and refunds of a product whose rows are still being prepared are Unknown (null), so the rules skip them by themselves.
    return productFindingDrafts({
      currency: read.currency,
      days: read.window.days,
      range: read.window.current,
      comparisonRange: read.window.comparison,
      storeReturnRatePct: read.ranking.storeReturnRate,
      rows: read.items as ProductFindingRow[],
    });
  };
}
export const productFindingSource = createProductFindingSource();
