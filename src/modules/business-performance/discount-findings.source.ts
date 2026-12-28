import { dateWindow } from '../../lib/store-dates.js';
import { orderDiscountNetEnabled } from '../feature-flags/index.js';
import type { FindingDraftSource } from '../intelligence/index.js';
import { BusinessPerformanceRepository } from './business-performance.repository.js';
import { taxNotReadIn, variableCostRatio } from './break-even.js';
import { DiscountEconomicsRepository } from './discount-economics.repository.js';
import { DISCOUNT_FINDINGS_DAYS, discountFindingDrafts } from './discount-findings.js';
import { adCostFactor } from './money-statement.js';
import { moneyQuerySchema, moneyService, type MoneyService } from './money.service.js';

/**
 * Raises discount findings from the orders that used one code and the same Money statement the Money screen shows (AHM-255).
 * Registered with the findings generator at worker start-up. A failed read throws, so the last good findings stay in place.
 */
export function createDiscountFindingSource(
  deps: {
    money?: Pick<MoneyService, 'read'>;
    discounts?: Pick<DiscountEconomicsRepository, 'groups'>;
    stores?: Pick<BusinessPerformanceRepository, 'storeSettings'>;
    discountNet?: (storeId: string) => Promise<boolean>;
  } = {},
): FindingDraftSource {
  const money = deps.money ?? moneyService;
  const discounts = deps.discounts ?? new DiscountEconomicsRepository();
  const stores = deps.stores ?? new BusinessPerformanceRepository();
  const discountNet = deps.discountNet ?? orderDiscountNetEnabled;
  return async (storeId) => {
    const statement = await money.read(storeId, moneyQuerySchema.parse({ days: DISCOUNT_FINDINGS_DAYS, groupBy: 'month', compare: 'false' }));
    const store = await stores.storeSettings(storeId);
    if (!store) return [];
    const window = dateWindow(statement.range.from, statement.range.to, store.ianaTimezone);
    const groups = await discounts.groups(storeId, statement.currency, window.instantFrom, window.instantTo);
    if (groups.length === 0) return [];
    // The costs of an unreadable line are in the statement and its revenue is not, so a ratio over the rest is too high: a
    // group that earns money would be said to lose it. Without the ratio a group is judged on its product cost alone.
    const unreadableLines = statement.total.revenue.netRevenue.state !== 'KNOWN' && (await discountNet(storeId));
    // The same for shipping the customer paid whose tax is not read: left out, it makes every order look dearer than it was.
    const taxNotRead = taxNotReadIn(statement);
    const variable = variableCostRatio(statement.total, { unreadableLines, taxNotRead });
    const ratio = unreadableLines || taxNotRead ? null : variable.ratio;
    const adSpend = statement.total.adSpend;
    const orders = statement.total.orders;
    return discountFindingDrafts({
      currency: statement.currency,
      range: { from: statement.range.from, to: statement.range.to },
      days: Math.round((Date.parse(`${statement.range.to}T00:00:00Z`) - Date.parse(`${statement.range.from}T00:00:00Z`)) / 86_400_000) + 1,
      variableRatio: { ratio, known: variable.state === 'KNOWN' && ratio !== null },
      adCostPerOrder: adSpend.state === 'KNOWN' && adSpend.amount !== null && orders > 0 ? (adSpend.amount * adCostFactor(statement.total)) / orders : null,
      groups,
    });
  };
}
export const discountFindingSource = createDiscountFindingSource();
