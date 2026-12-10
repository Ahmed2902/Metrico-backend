import { moneyService, type MoneyService } from '../business-performance/index.js';
import type { FindingDraftSource } from '../intelligence/index.js';
import { orderEconomics } from './order-economics.js';
import { SPIKE_BASELINE_DAYS, SPIKE_RECENT_DAYS, storefrontFindingDrafts } from './storefront.findings.js';
import { storefrontService, type StorefrontService } from './storefront.service.js';

/**
 * Raises storefront funnel findings from the same read the funnel API returns (AHM-236). Registered with the findings
 * generator at worker start-up. Reads complete days only (ending yesterday). A failed read throws, so the last good
 * findings stay in place.
 */
export function createStorefrontFindingSource(deps: { storefront?: Pick<StorefrontService, 'funnel'>; money?: Pick<MoneyService, 'read'> } = {}): FindingDraftSource {
  const storefront = deps.storefront ?? storefrontService;
  const money = deps.money ?? moneyService;
  return async (storeId) => {
    const days = SPIKE_RECENT_DAYS + SPIKE_BASELINE_DAYS;
    const [read, economics] = await Promise.all([
      storefront.funnel(storeId, { days, excludeToday: 'true' }),
      orderEconomics(money, storeId),
    ]);
    return storefrontFindingDrafts({ days: read.byDay, sources: read.bySource, range: { from: read.range.from, to: read.range.to }, economics });
  };
}

export const storefrontFindingSource = createStorefrontFindingSource();
