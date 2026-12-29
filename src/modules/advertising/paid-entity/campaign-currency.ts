import { inStoreCurrency } from '../read/ad-currency.js';
import { UnifiedPaidEntityRepository } from './paid-entity.repository.js';
import type { UnifiedPaidEntityService } from './paid-entity.service.js';

type CampaignItem = Awaited<ReturnType<UnifiedPaidEntityService['list']>>['items'][number];
type Period = 'current' | 'comparison';
/** A campaign with its spend in the store currency. `accountSpend` keeps what the ad account said, for shares of its own ads. */
export type StoreCurrencyCampaign = CampaignItem & { accountSpend?: Record<Period, number | null> };

/**
 * Campaigns for advice, which compares spend with sales: spend in another currency is converted at the rate of each day. Only
 * the spend is, because nothing else advice reads is an amount of the account, and the budget is taken off: it is set in the
 * account's currency, so advice then speaks of a week of spend. A campaign with a day that has no rate yet stays as it was,
 * and nothing is advised for it.
 */
export async function campaignsInStoreCurrency(
  items: readonly CampaignItem[], storeCurrency: string, window: Partial<Record<Period, { from: string; to: string }>>, now: Date,
  repository: Pick<UnifiedPaidEntityRepository, 'campaignDays'> = new UnifiedPaidEntityRepository(),
): Promise<StoreCurrencyCampaign[]> {
  const foreign = items.filter((item) => item.currency !== null && item.currency !== storeCurrency).map((item) => item.entity.id);
  if (foreign.length === 0) return [...items];
  const spendIn = async (range: { from: string; to: string }) => {
    const days = await repository.campaignDays(foreign, range.from, range.to);
    const converted = await inStoreCurrency(days, storeCurrency, now);
    return (campaignId: string): number | null => {
      const own = converted.filter((day) => day.campaignId === campaignId);
      const complete = own.length === days.filter((day) => day.campaignId === campaignId).length && own.every((day) => day.currency === storeCurrency);
      return complete ? own.reduce((sum, day) => sum + day.spend, 0) : null;
    };
  };
  const periods = Object.keys(window) as Period[];
  const reads = await Promise.all(periods.map((period) => spendIn(window[period]!)));
  return items.map((item) => {
    if (!foreign.includes(item.entity.id)) return item;
    const spend = reads.map((read) => read(item.entity.id));
    if (spend.includes(null)) return item;
    const figures = Object.fromEntries(periods.map((period, i) => [period, { ...item[period], spend: item[period].spend === null ? null : spend[i]! }]));
    return {
      ...item, ...figures, currency: storeCurrency, accountSpend: { current: item.current.spend, comparison: item.comparison.spend },
      entity: { ...item.entity, metadata: { ...(item.entity.metadata as Record<string, unknown>), budgetAmount: null } as CampaignItem['entity']['metadata'] },
    };
  });
}
