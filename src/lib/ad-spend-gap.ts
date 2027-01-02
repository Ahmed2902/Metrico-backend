/** Why the ad spend of a channel is not fully known in a period, and where it is fixed. One rule for Money, the profit and loss page, the Home overview and the Ads board. */
export interface SpendGap {
  code: 'ADS_NOT_AVAILABLE' | 'ADS_STOPPED' | 'ADS_BEFORE_FIRST_READ' | 'ADS_OTHER_CURRENCY';
  count: null;
  fixPath: string;
}

const SETTINGS: Record<string, string> = { META: 'meta', TIKTOK: 'tiktok', GOOGLE_ADS: 'google-ads' };

/** The plan does not let Metrico read ad spend until a channel is chosen. */
export const adsBlockedGap = (): SpendGap => ({ code: 'ADS_NOT_AVAILABLE', count: null, fixPath: '/app/settings?tab=billing' });

/** Spend of a day is unknown for one of three reasons only: the channel stopped, the day is before its first import, or the account is in another currency. */
export function adSpendGap(provider: string, channel: { state: string; knownThrough: string | null; knownFrom?: string | null } | undefined, range: { from: string; to: string }): SpendGap {
  const code =
    channel?.state === 'STOPPED' && (channel.knownThrough === null || channel.knownThrough < range.to)
      ? 'ADS_STOPPED'
      : channel?.knownFrom && channel.knownFrom > range.from
        ? 'ADS_BEFORE_FIRST_READ'
        : 'ADS_OTHER_CURRENCY';
  return { code, count: null, fixPath: `/app/integrations#${SETTINGS[provider] ?? 'meta'}-integration` };
}
