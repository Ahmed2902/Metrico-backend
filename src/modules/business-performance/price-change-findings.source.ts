import type { FindingDraftSource } from '../intelligence/index.js';
import { PRICE_CHANGE_FINDINGS_DAYS, PRICE_CHANGE_FINDINGS_READ, priceChangeFindingDrafts } from './price-change-findings.js';
import { priceChangesService, type PriceChangesService } from './price-changes.service.js';

/**
 * Raises a price change after which profit is lower, from the same results the price changes screen shows. A failed read
 * throws, so the last good findings stay in place.
 */
export function createPriceChangeFindingSource(prices: Pick<PriceChangesService, 'recent'> = priceChangesService): FindingDraftSource {
  return async (storeId) => priceChangeFindingDrafts(await prices.recent(storeId, PRICE_CHANGE_FINDINGS_DAYS, PRICE_CHANGE_FINDINGS_READ));
}
export const priceChangeFindingSource = createPriceChangeFindingSource();
