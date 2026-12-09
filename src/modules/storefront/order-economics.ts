import { moneyQuerySchema, type MoneyService } from '../business-performance/index.js';
import { logger } from '../../lib/logger.js';
import type { OrderEconomics } from './storefront.findings.js';

export const ECONOMICS_DAYS = 30;

/** What one order leaves before ads over the last 30 days, from the Money statement. A failed read leaves the amounts Unknown, not the findings out. */
export async function orderEconomics(money: Pick<MoneyService, 'read'>, storeId: string): Promise<OrderEconomics | null> {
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
