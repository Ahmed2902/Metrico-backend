/**
 * Which days of ad spend are really known (store flag `ad-spend-freshness`). Pure: no database, no clock.
 *
 * A day an ad account was not read for has no spend row, and that is not a day without spend. The ad accounts are read once a
 * day, so the last day or two are always missing: up to `MAX_AD_SYNC_GAP_DAYS` full days the numbers stay as they are and the
 * answer says up to which day spend is known. Longer than that a channel has stopped, and its days since are Unknown. Days
 * up to the last read are never touched, however long ago it was.
 */
import { addDateDays, storeDate } from '../../lib/store-dates.js';
import type { AdChannelRead } from '../advertising/index.js';
import { MAX_AD_SYNC_GAP_DAYS } from './cash-forecast.js';

export type AdChannelState =
  /** Read lately. */
  | 'CURRENT'
  /** Connected, and not read for too long, or never. */
  | 'STOPPED'
  /** No longer connected: nothing more is expected from it. */
  | 'DISCONNECTED';

export interface AdChannelFreshness {
  provider: AdChannelRead['provider'];
  state: AdChannelState;
  /** The last full day whose spend was read. Null: none. */
  knownThrough: string | null;
}

export function adChannelFreshness(channels: readonly AdChannelRead[], today: string, timeZone: string): AdChannelFreshness[] {
  return channels.map(({ provider, connected, readAt }) => {
    // The day of the read itself was not over yet.
    const knownThrough = readAt === null ? null : addDateDays(storeDate(readAt, timeZone), -1);
    const stopped = knownThrough === null || addDateDays(knownThrough, MAX_AD_SYNC_GAP_DAYS + 1) < today;
    return { provider, state: !connected ? 'DISCONNECTED' : stopped ? 'STOPPED' : 'CURRENT', knownThrough };
  });
}

interface AdSpendDay {
  date: string;
  adSpend: Array<{ provider: AdChannelRead['provider']; amount: number; unavailable: number }>;
}

/** Marks the days a stopped channel was not read for as unknown. What was read of such a day stays as the known part. */
export function withUnreadDays<T extends AdSpendDay>(days: readonly T[], channels: readonly AdChannelFreshness[], today: string): T[] {
  const stopped = channels.filter((c) => c.state === 'STOPPED');
  if (stopped.length === 0) return [...days];
  return days.map((day) => {
    const unread = stopped.filter((c) => day.date <= today && (c.knownThrough === null || day.date > c.knownThrough));
    if (unread.length === 0) return day;
    const adSpend = day.adSpend.map((a) => (unread.some((c) => c.provider === a.provider) ? { ...a, unavailable: a.unavailable + 1 } : a));
    for (const { provider } of unread) if (!adSpend.some((a) => a.provider === provider)) adSpend.push({ provider, amount: 0, unavailable: 1 });
    return { ...day, adSpend };
  });
}

const NAMES: Record<AdChannelRead['provider'], string> = { META: 'Meta', TIKTOK: 'TikTok', GOOGLE_ADS: 'Google Ads' };

/** What to say about a period that ends after the last day known. Nothing for one that ends before it. */
export function adFreshnessNotes(channels: readonly AdChannelFreshness[], to: string) {
  return channels
    .filter((c) => c.knownThrough === null || to > c.knownThrough)
    .map((c) => {
      const name = NAMES[c.provider];
      const through = c.knownThrough;
      if (c.state === 'CURRENT') return { code: 'AD_SPEND_NOT_READ_YET', severity: 'INFO' as const, message: `${name} spend is known up to ${through}. Later spend is not in these numbers yet, so profit can still go down.`, provider: c.provider, date: through };
      if (c.state === 'STOPPED')
        return { code: 'AD_SPEND_STOPPED', severity: 'WARNING' as const, message: through === null ? `${name} is connected, but its spend was never read, so it is Unknown, not zero.` : `${name} spend was last read for ${through}. The days after it are Unknown, not zero. Check the connection.`, provider: c.provider, date: through };
      return { code: 'AD_CHANNEL_DISCONNECTED', severity: 'WARNING' as const, message: through === null ? `${name} is disconnected, and its spend is not counted.` : `${name} is disconnected. The spend read for every account it had stays counted, up to ${through}. Spend after that is not counted.`, provider: c.provider, date: through };
    });
}
