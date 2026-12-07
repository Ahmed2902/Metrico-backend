import type { FindingDraftSource } from '../intelligence/index.js';
import { SPIKE_BASELINE_DAYS, SPIKE_RECENT_DAYS, storefrontFindingDrafts } from './storefront.findings.js';
import { storefrontService, type StorefrontService } from './storefront.service.js';

/**
 * Raises storefront funnel findings from the same read the funnel API returns (AHM-236). Registered with the findings
 * generator at worker start-up. Reads complete days only (ending yesterday). A failed read throws, so the last good
 * findings stay in place.
 */
export function createStorefrontFindingSource(deps: { storefront?: Pick<StorefrontService, 'funnel'> } = {}): FindingDraftSource {
  const storefront = deps.storefront ?? storefrontService;
  return async (storeId) => {
    const days = SPIKE_RECENT_DAYS + SPIKE_BASELINE_DAYS;
    const read = await storefront.funnel(storeId, { days, excludeToday: 'true' });
    return storefrontFindingDrafts({ days: read.byDay, sources: read.bySource, range: { from: read.range.from, to: read.range.to } });
  };
}
export const storefrontFindingSource = createStorefrontFindingSource();
