import { featureFlagService } from '../feature-flags/index.js';
import type { FindingDraftSource } from '../intelligence/index.js';
import { cashFindingDrafts } from './cash-findings.js';
import { CASH_FORECAST_FLAG } from './cash-forecast-switch.js';
import { cashForecastService, type CashForecastService } from './cash-forecast.service.js';
import { cashForecastQuerySchema } from './cash-settings.schema.js';
import { cashSettingsService, type CashSettingsService } from './cash-settings.service.js';

/**
 * Warns before cash runs low, from the same forecast the merchant sees. While the forecast is hidden there are no drafts, and the
 * daily run closes a finding that was still open. Without a balance there is nothing to warn about, so
 * the orders are not read. A failed read throws, so the last good finding stays in place.
 */
export function createCashFindingSource(forecast: Pick<CashForecastService, 'read'> = cashForecastService, settings: Pick<CashSettingsService, 'current'> = cashSettingsService, flags: Pick<typeof featureFlagService, 'isEnabledOrThrow'> = featureFlagService): FindingDraftSource {
  return async (storeId) => {
    if (!(await flags.isEnabledOrThrow(storeId, CASH_FORECAST_FLAG))) return [];
    const balance = await settings.current(storeId);
    if (balance === null || balance.amount === null) return [];
    return cashFindingDrafts(await forecast.read(storeId, cashForecastQuerySchema.parse({})));
  };
}
export const cashFindingSource = createCashFindingSource();
