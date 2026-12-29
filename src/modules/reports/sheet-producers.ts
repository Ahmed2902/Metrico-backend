import { AppError } from '../../errors/app-error.js';
import { adsService } from '../ads/index.js';
import { campaignsInStoreCurrency } from '../advertising/index.js';
import { productLeaderboardService } from '../analytics/index.js';
import { costsAndExpensesService, moneyService, WHO_OWES_WHAT_FLAG, whoOwesWhatService } from '../business-performance/index.js';
import { customersService } from '../customers/index.js';
import { featureFlagService } from '../feature-flags/index.js';
import { buyingPlanService, valuationService } from '../inventory/index.js';
import { frequencyOf, periodBefore, type Range } from './review-producer.js';
import { reviewComparison } from './review-section.js';
import { adsSheet, customerSheet, monthCostsSheet, owedSheet, productSheet, stockSheet, type Campaign, type SlowStock } from './sheet-builders.js';

/** Reads for the sheets: the services behind the pages, over the period of the report. */
async function moneyOf(storeId: string, range: Range) {
  const read = ({ from, to }: { from: string; to: string }) => moneyService.read(storeId, { from, to, days: range.days, groupBy: 'month', compare: false });
  const before = periodBefore(range);
  const [current, previous, firstOrderDay] = await Promise.all([read(range), read(before), moneyService.firstOrderDay(storeId)]);
  return { current, previous, comparison: reviewComparison(before, firstOrderDay, frequencyOf(range), { current: current.total.orders, previous: previous.total.orders }) };
}

const CAMPAIGNS_READ = 100;
export async function produceAds(storeId: string, range: Range) {
  const period = { from: range.from, to: range.to, days: range.days };
  const [money, ads, list] = await Promise.all([moneyOf(storeId, range), adsService.overview(storeId, period), adsService.entityList(storeId, 'CAMPAIGN', { provider: 'ALL', ...period, page: 1, limit: CAMPAIGNS_READ })]);
  const campaigns = (await campaignsInStoreCurrency(list.items, ads.currency, { current: period }, new Date())) as unknown as Campaign[];
  const spent = campaigns.filter((c) => c.current.spend === null || c.current.spend > 0).sort((a, b) => (b.current.spend ?? -1) - (a.current.spend ?? -1));
  return adsSheet({ ads, campaigns: spent, campaignTotal: spent.length + Math.max(0, list.pagination.total - list.items.length), money: money.current, before: money.previous, comparison: money.comparison });
}

export async function produceStock(storeId: string) {
  const [plan, stock, slow] = await Promise.all([buyingPlanService.read(storeId), valuationService.read(storeId, { limit: 1 }), valuationService.read(storeId, { onlySlowMoving: 'true', limit: 25 })]);
  return stockSheet(plan, stock, slow.items as unknown as SlowStock[]);
}

export async function produceProducts(storeId: string, range: Range) {
  const before = periodBefore(range);
  const [{ comparison }, answer] = await Promise.all([
    moneyOf(storeId, range),
    productLeaderboardService.read(storeId, { days: range.days, from: range.from, to: range.to, compareTo: before, limit: 100, sort: 'CONTRIBUTION', images: false } as never),
  ]);
  return productSheet(answer, comparison);
}

export async function produceCustomers(storeId: string, range: Range) {
  const [{ comparison }, answer] = await Promise.all([moneyOf(storeId, range), customersService.read(storeId, { from: range.from, to: range.to, days: range.days, compare: true } as never)]);
  // The Customers page compares with the same number of days before. A change is shown only when that is the period before of this report.
  const same = answer.previous?.range.from === comparison.from && answer.previous.range.to === comparison.to;
  return customerSheet(answer, same || !comparison.complete ? comparison : { ...(answer.previous?.range ?? comparison), complete: answer.previous !== null, note: answer.previous ? null : 'Metrico has no whole period before to compare with.' });
}

export async function produceMonthCosts(storeId: string, range: Range) {
  return monthCostsSheet(await costsAndExpensesService.read(storeId, { month: range.from.slice(0, 7), kind: [], page: 1, limit: 100_000 }));
}

export async function produceOwed(storeId: string) {
  if (!(await featureFlagService.isEnabledOrThrow(storeId, WHO_OWES_WHAT_FLAG))) throw new AppError('Who owes what is not switched on for this store', 409, 'FEATURE_DISABLED');
  return owedSheet(await whoOwesWhatService.read(storeId));
}
