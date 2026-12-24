import type { FindingDraftSource } from '../intelligence/index.js';
import { storeDate } from '../../lib/store-dates.js';
import { purchasePaymentDrafts } from './purchase-findings.js';
import { StockPurchaseRepository } from './purchase.repository.js';

/** Supplier payments due within a week or late, from the merchant's own purchases. A failed read throws, so the last good findings stay in place. */
export function createPurchaseFindingSource(repository: Pick<StockPurchaseRepository, 'storeInfo' | 'outstanding'> = new StockPurchaseRepository()): FindingDraftSource {
  return async (storeId, now) => {
    const store = await repository.storeInfo(storeId);
    if (!store) return [];
    return purchasePaymentDrafts(await repository.outstanding(storeId), storeDate(now, store.ianaTimezone));
  };
}
export const purchaseFindingSource = createPurchaseFindingSource();
