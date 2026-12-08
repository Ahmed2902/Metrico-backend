import { addDateDays } from '../../../lib/store-dates.js';
import { unifiedAdvertisingDailyQuerySchema } from '../../advertising/index.js';
import type { FindingDraftSource } from '../../intelligence/index.js';
import { adsTrendDrafts, ADS_TREND_WEEKS, type AdsTrendChannel } from './ads-trend-findings.js';
import { advertisingDailyReadService, type AdvertisingDailyReadService } from './advertising-daily.read.service.js';

/**
 * Raises ad-channel history findings from the daily series the Ads graphs use (AHM-247). Registered with the findings
 * generator at worker start-up. The window ends yesterday so the four weeks are complete days. A failed read throws,
 * so the last good findings stay in place.
 */
export function createAdsTrendFindingSource(deps: { daily?: Pick<AdvertisingDailyReadService, 'read'> } = {}): FindingDraftSource {
  const daily = deps.daily ?? advertisingDailyReadService;
  return async (storeId, now) => {
    const days = ADS_TREND_WEEKS * 7;
    const read = await daily.read(
      storeId,
      unifiedAdvertisingDailyQuerySchema.parse({ days, breakdown: 'provider' }),
      new Date(now.getTime() - 86_400_000),
    );
    const to = read.window.current.to;
    const from = addDateDays(to, -(days - 1));
    const byProvider = new Map<string, typeof read.points>();
    for (const point of read.points) {
      if (!point.provider) continue;
      byProvider.set(point.provider, [...(byProvider.get(point.provider) ?? []), point]);
    }
    const channels: AdsTrendChannel[] = [];
    for (const [provider, points] of byProvider) {
      const currencies = new Set(points.map((p) => p.currency));
      if (currencies.size !== 1 || currencies.has('UNKNOWN')) continue;
      const weeks: AdsTrendChannel['weeks'] = [];
      for (let w = 0; w < ADS_TREND_WEEKS; w++) {
        const weekFrom = addDateDays(from, w * 7);
        const weekTo = addDateDays(weekFrom, 6);
        const inWeek = points.filter((p) => p.date >= weekFrom && p.date <= weekTo);
        const sum = (pick: (p: (typeof points)[number]) => number | null) =>
          inWeek.length === 0 || inWeek.some((p) => pick(p) === null) ? null : inWeek.reduce((total, p) => total + (pick(p) ?? 0), 0);
        weeks.push({
          from: weekFrom,
          to: weekTo,
          spend: inWeek.reduce((total, p) => total + p.spend, 0),
          purchaseValue: sum((p) => p.purchaseValue),
          purchases: sum((p) => p.purchases),
        });
      }
      channels.push({ provider: provider as AdsTrendChannel['provider'], currency: [...currencies][0]!, weeks });
    }
    return adsTrendDrafts({ channels });
  };
}
export const adsTrendFindingSource = createAdsTrendFindingSource();
