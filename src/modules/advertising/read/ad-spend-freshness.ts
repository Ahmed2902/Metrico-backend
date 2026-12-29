/**
 * Which days of ad spend are really known (store flag `ad-spend-freshness`). The rule is pure: no database, no clock.
 *
 * A day an ad account was not read for has no spend row, and that is not a day without spend. The ad accounts are read once a
 * day, so the last day or two are always missing: up to `MAX_AD_SYNC_GAP_DAYS` full days the numbers stay as they are and the
 * answer says up to which day spend is known. Longer than that a channel has stopped, and its days since are Unknown. Days
 * up to the last read are never touched, however long ago it was. The first import only goes back so far: the days before it
 * are Unknown too, so a period of last year is never compared with a spend of 0 that nobody read.
 */
import { addDateDays, storeDate } from '../../../lib/store-dates.js';
import type { featureFlagService } from '../../feature-flags/index.js';
import type { AdChannelRead, UnifiedAdvertisingService } from './advertising.service.js';

/** Full days ad spend may be missing before a channel counts as stopped. The accounts are read once a day. */
export const MAX_AD_SYNC_GAP_DAYS = 3;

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
  /** The first day whose spend was read. Null: none, or not recorded. */
  knownFrom: string | null;
  /** The other currencies its spend is converted from, at the rate of each day. Absent: none. */
  convertedFrom?: string[];
}

export function adChannelFreshness(channels: readonly AdChannelRead[], today: string, timeZone: string): AdChannelFreshness[] {
  return channels.map(({ provider, connected, readAt, readFrom, converted }) => {
    // The day of the read itself was not over yet.
    const readThrough = readAt === null ? null : addDateDays(storeDate(readAt, timeZone), -1);
    // Spend in another currency is known once the rate of its day is out.
    const knownThrough = readThrough !== null && converted && converted.through < readThrough ? converted.through : readThrough;
    const stopped = knownThrough === null || addDateDays(knownThrough, MAX_AD_SYNC_GAP_DAYS + 1) < today;
    return { provider, state: !connected ? 'DISCONNECTED' : stopped ? 'STOPPED' : 'CURRENT', knownThrough, knownFrom: readFrom ?? null, ...(converted ? { convertedFrom: converted.currencies } : {}) };
  });
}

export interface AdSpendRow {
  date: string;
  provider: AdChannelRead['provider'];
  amount: number;
  /** Accounts whose spend of that day is not known. */
  unavailable: number;
}

/** Marks the days of a range a channel was not read for as unknown: after it stopped, and before its first import. What was read of such a day stays as the known part. */
export function withUnreadDays(rows: readonly AdSpendRow[], channels: readonly AdChannelFreshness[], range: { from: string; to: string; today: string }): AdSpendRow[] {
  const out = rows.map((row) => ({ ...row }));
  const last = range.to < range.today ? range.to : range.today;
  const mark = (provider: AdSpendRow['provider'], first: string, until: string) => {
    for (let date = first; date <= until; date = addDateDays(date, 1)) {
      const row = out.find((r) => r.date === date && r.provider === provider);
      if (row) row.unavailable += 1;
      else out.push({ date, provider, amount: 0, unavailable: 1 });
    }
  };
  for (const { provider, state, knownThrough, knownFrom } of channels) {
    if (state === 'STOPPED') mark(provider, knownThrough !== null && knownThrough >= range.from ? addDateDays(knownThrough, 1) : range.from, last);
    if (knownFrom !== null && knownFrom > range.from) mark(provider, range.from, knownFrom <= last ? addDateDays(knownFrom, -1) : last);
  }
  return out;
}

interface Readers {
  advertising: Pick<UnifiedAdvertisingService, 'dailySpend'>;
  flags: Pick<typeof featureFlagService, 'isEnabled'>;
}
export const AD_SPEND_FRESHNESS_FLAG = 'ad-spend-freshness';

/**
 * Daily ad spend as every screen that shows money counts it: Money, the Ads overview and the analytics overview. `channels` is
 * null while the store flag is off, or when the plan blocks the read; the spend is then as it was read.
 */
export async function readAdSpend({ advertising, flags }: Readers, storeId: string, range: { from: string; to: string; today: string; timeZone: string }) {
  const checkFreshness = await flags.isEnabled(storeId, AD_SPEND_FRESHNESS_FLAG);
  const read = await advertising.dailySpend(storeId, range.from, range.to, { includeDisconnected: checkFreshness });
  const channels = checkFreshness && !read.blocked ? adChannelFreshness(read.channels, range.today, range.timeZone) : null;
  return { ...read, days: channels ? withUnreadDays(read.days, channels, range) : read.days, freshness: channels };
}

/**
 * Which channels have stopped, as text for the key of a stored answer. Stored answers last until the source data changes, and a
 * channel stops exactly when nothing changes. Empty while the flag is off, so nothing stored is lost before it is switched on.
 */
export async function adSpendState({ advertising, flags }: { advertising: Pick<UnifiedAdvertisingService, 'adChannels'> } & Pick<Readers, 'flags'>, storeId: string, now: Date): Promise<string> {
  if (!(await flags.isEnabled(storeId, AD_SPEND_FRESHNESS_FLAG))) return '';
  const { channels, timeZone } = await advertising.adChannels(storeId);
  const states = adChannelFreshness(channels, storeDate(now, timeZone), timeZone).map((c) => `${c.provider}=${c.state}${c.state === 'STOPPED' ? `@${c.knownThrough ?? 'never'}` : ''}${c.convertedFrom ? `~${c.knownThrough}` : ''}`);
  return `ads:${states.sort().join(',')}`;
}

/** Whether a period starts before the first import of a channel. */
export function startsBeforeFirstRead(channel: Pick<AdChannelFreshness, 'knownFrom'> | undefined, from: string): boolean {
  return channel !== undefined && channel.knownFrom !== null && from < channel.knownFrom;
}

/** Whether a period holds days a channel was not read for. The same rule as `withUnreadDays`. */
export function hasUnreadDays(channel: AdChannelFreshness | undefined, from: string, to: string, today: string): boolean {
  return startsBeforeFirstRead(channel, from) || (channel?.state === 'STOPPED' && (channel.knownThrough === null || channel.knownThrough < (to < today ? to : today)));
}

/** For a read with its own ad facts: how each channel stands, and the accounts of disconnected channels that keep their spend. Null while the store flag is off. */
export async function adSpendChannels({ advertising, flags }: { advertising: Pick<UnifiedAdvertisingService, 'adChannels'> } & Pick<Readers, 'flags'>, storeId: string, today: string) {
  if (!(await flags.isEnabled(storeId, AD_SPEND_FRESHNESS_FLAG))) return null;
  const { channels, timeZone, disconnectedAccounts } = await advertising.adChannels(storeId);
  return { freshness: adChannelFreshness(channels, today, timeZone), disconnectedAccounts };
}

const NAMES: Record<AdChannelRead['provider'], string> = { META: 'Meta', TIKTOK: 'TikTok', GOOGLE_ADS: 'Google Ads' };

/** What to say about a period that starts before the first day known, or ends after the last. Nothing for one in between. */
export function adFreshnessNotes(channels: readonly AdChannelFreshness[], from: string, to: string) {
  const before = channels
    .filter((c) => startsBeforeFirstRead(c, from))
    .map((c) => ({ code: 'AD_SPEND_NOT_KNOWN_BEFORE', severity: 'WARNING' as const, message: `${NAMES[c.provider]} spend is known from ${c.knownFrom}. The days before it were never read, so they are Unknown, not zero.`, provider: c.provider, date: c.knownFrom }));
  const after = channels
    .filter((c) => c.knownThrough === null || to > c.knownThrough)
    .map((c) => {
      const name = NAMES[c.provider];
      const through = c.knownThrough;
      if (c.state === 'CURRENT') return { code: 'AD_SPEND_NOT_READ_YET', severity: 'INFO' as const, message: `${name} spend is known up to ${through}. Later spend is not in these numbers yet, so profit can still go down.`, provider: c.provider, date: through };
      if (c.state === 'STOPPED')
        return { code: 'AD_SPEND_STOPPED', severity: 'WARNING' as const, message: through === null ? `${name} is connected, but its spend was never read, so it is Unknown, not zero.` : `${name} spend was last read for ${through}. The days after it are Unknown, not zero. Check the connection.`, provider: c.provider, date: through };
      return { code: 'AD_CHANNEL_DISCONNECTED', severity: 'WARNING' as const, message: through === null ? `${name} is disconnected, and its spend is not counted.` : `${name} is disconnected. The spend read for every account it had stays counted, up to ${through}. Spend after that is not counted.`, provider: c.provider, date: through };
    });
  const converted = channels
    .filter((c) => c.convertedFrom)
    .map((c) => ({ code: 'AD_SPEND_CONVERTED', severity: 'INFO' as const, message: `${NAMES[c.provider]} spend in ${c.convertedFrom!.join(' and ')} is converted at the exchange rate of the day it was spent. A weekend uses the last rate before it.`, provider: c.provider, date: null }));
  return [...before, ...after, ...converted];
}
