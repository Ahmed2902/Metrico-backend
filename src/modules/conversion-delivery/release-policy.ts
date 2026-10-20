import { AppError } from '../../errors/app-error.js';

export const CAPI_ENABLED = false;
export function requireCapiEnabled(): void {
  if (!CAPI_ENABLED)
    throw new AppError('Conversion delivery is unavailable in this release.', 410, 'CAPI_DISABLED');
}
