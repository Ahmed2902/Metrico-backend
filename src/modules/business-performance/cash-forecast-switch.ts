import { AppError } from '../../errors/app-error.js';
import { featureFlagService } from '../feature-flags/index.js';

/**
 * The cash forecast is hidden until it has a real forecasting model (AHM-327): the store flag `cash-forecast`, off by default.
 * Balances and settings stay as they are, and the code stays for the stores it is switched on for.
 */
export const CASH_FORECAST_FLAG = 'cash-forecast';

/** Refuses the read while it is hidden, for the page and the connected AI alike. */
export async function requireCashForecast(storeId: string): Promise<void> {
  if (!(await featureFlagService.isEnabled(storeId, CASH_FORECAST_FLAG))) throw new AppError('The cash forecast is not switched on for this store', 404, 'CASH_FORECAST_NOT_ENABLED');
}
