import { addDateDays } from '../../lib/store-dates.js';
import type { UnifiedAdvertisingService } from '../advertising/index.js';
import type { featureFlagService } from '../feature-flags/index.js';
import { adChannelFreshness, withUnreadDays } from './ad-spend-freshness.js';
import { AD_PROVIDERS, type DayMoney } from './money-statement.js';

/**
 * Ad spend for every day of a store-local range, as the statement counts it. The one step Money and the Ads overview share, so
 * a channel's spend is the same on both. A channel the plan will not let us read leaves every day Unknown, not zero. With the
 * store flag `ad-spend-freshness` the days a stopped channel was not read for are Unknown too, and a disconnected channel keeps
 * the spend it had.
 */
export async function adSpendDays(
  deps: { advertising: Pick<UnifiedAdvertisingService, 'dailySpend'>; flags: Pick<typeof featureFlagService, 'isEnabled'> },
  storeId: string,
  range: { from: string; to: string; today: string; timeZone: string },
) {
  const checkFreshness = await deps.flags.isEnabled(storeId, 'ad-spend-freshness');
  const read = await deps.advertising.dailySpend(storeId, range.from, range.to, { includeDisconnected: checkFreshness });
  const channels = checkFreshness && !read.blocked ? adChannelFreshness(read.channels, range.today, range.timeZone) : null;

  const byDate = new Map<string, DayMoney['adSpend']>();
  for (const { date, provider, amount, unavailable } of read.days) byDate.set(date, [...(byDate.get(date) ?? []), { provider, amount, unavailable }]);
  let days: Array<{ date: string; adSpend: DayMoney['adSpend'] }> = [];
  for (let date = range.from; date <= range.to; date = addDateDays(date, 1)) {
    days.push({ date, adSpend: read.blocked ? AD_PROVIDERS.map((provider) => ({ provider, amount: 0, unavailable: 1 })) : (byDate.get(date) ?? []) });
  }
  if (channels) days = withUnreadDays(days, channels, range.today);

  return {
    read,
    /** How far each channel is known. Null with the flag off, and when spend is blocked. */
    channels,
    byDate: new Map(days.map((d) => [d.date, d.adSpend])),
    /** Nothing was ever spent on ads as far as Metrico can know: a known 0. */
    noAdChannels: read.connectedProviders.length === 0 && !read.blocked && !channels?.length,
    connectedChannels: read.blocked ? null : read.connectedProviders,
  };
}
