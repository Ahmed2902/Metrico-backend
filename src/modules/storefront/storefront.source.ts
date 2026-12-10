import { moneyQuerySchema, moneyService, type MoneyService } from '../business-performance/index.js';
import type { FindingDraftSource } from '../intelligence/index.js';
import { logger } from '../../lib/logger.js';
import { SPIKE_BASELINE_DAYS, SPIKE_RECENT_DAYS, storefrontFindingDrafts, type OrderEconomics } from './storefront.findings.js';
import { storefrontService, type StorefrontService } from './storefront.service.js';

/**
 * Raises storefront funnel findings from the same read the funnel API returns (AHM-236). Registered with the findings
 * generator at worker start-up. Reads complete days only (ending yesterday). A failed read throws, so the last good
 * findings stay in place.
 */
export const ECONOMICS_DAYS = 30;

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

/** What one order leaves before ads over the last 30 days, from the Money statement. A failed read leaves the amounts Unknown, not the findings out. */
async function orderEconomics(money: Pick<MoneyService, 'read'>, storeId: string): Promise<OrderEconomics | null> {
  try {
    const statement = await money.read(storeId, moneyQuerySchema.parse({ days: ECONOMICS_DAYS, groupBy: 'month', compare: 'false' }));
    const total = statement.total;
    if (total.orders <= 0 || total.contributionBeforeAds.state === 'UNKNOWN') return null;
    const amount = total.contributionBeforeAds.state === 'KNOWN' ? total.contributionBeforeAds.amount : total.contributionBeforeAds.knownAmount;
    if (amount === null) return null;
    return { currency: statement.currency, contributionPerOrder: amount / total.orders, state: total.contributionBeforeAds.state === 'KNOWN' ? 'KNOWN' : 'PARTIAL', days: ECONOMICS_DAYS };
  } catch (err) {
    logger.warn({ err, storeId }, 'Storefront findings: order economics not read; amounts stay Unknown');
    return null;
  }
}
export const storefrontFindingSource = createStorefrontFindingSource();
