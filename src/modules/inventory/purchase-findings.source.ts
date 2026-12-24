import type { FindingDraftSource } from '../intelligence/index.js';
import { addDateDays, storeDate } from '../../lib/store-dates.js';
import { PAYMENT_DUE_DAYS, purchasePaymentDrafts } from './purchase-findings.js';
import { StockPurchaseRepository } from './purchase.repository.js';

/** Supplier payments due within a week or late, from the merchant's own purchases. A failed read throws, so the last good findings stay in place. */
export function createPurchaseFindingSource(repository: Pick<StockPurchaseRepository, 'storeInfo' | 'paymentsDue'> = new StockPurchaseRepository()): FindingDraftSource {
  return async (storeId, now) => {
    const store = await repository.storeInfo(storeId);
    if (!store) return [];
    const today = storeDate(now, store.ianaTimezone);
    return purchasePaymentDrafts(await repository.paymentsDue(storeId, addDateDays(today, PAYMENT_DUE_DAYS)), today);
  };
}
export const purchaseFindingSource = createPurchaseFindingSource();
