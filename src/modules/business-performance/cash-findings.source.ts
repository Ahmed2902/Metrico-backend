import type { FindingDraftSource } from '../intelligence/index.js';
import { cashFindingDrafts } from './cash-findings.js';
import { cashForecastService, type CashForecastService } from './cash-forecast.service.js';
import { cashForecastQuerySchema } from './cash-settings.schema.js';
import { cashSettingsService, type CashSettingsService } from './cash-settings.service.js';

/**
 * Warns before cash runs low, from the same forecast the merchant sees. Without a balance there is nothing to warn about, so
 * the orders are not read. A failed read throws, so the last good finding stays in place.
 */
export function createCashFindingSource(forecast: Pick<CashForecastService, 'read'> = cashForecastService, settings: Pick<CashSettingsService, 'current'> = cashSettingsService): FindingDraftSource {
  return async (storeId) => {
    const balance = await settings.current(storeId);
    if (balance === null || balance.amount === null) return [];
    return cashFindingDrafts(await forecast.read(storeId, cashForecastQuerySchema.parse({})));
  };
}
export const cashFindingSource = createCashFindingSource();
