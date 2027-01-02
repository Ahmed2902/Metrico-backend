import { adsBlockedGap, adSpendGap, type SpendGap } from '../../../lib/ad-spend-gap.js';
import { addDateDays, type AnalyticsWindows } from '../../../lib/store-dates.js';

/** The daily spend Finance and the Ads pages use: every connected ad platform, in the store currency. */
export interface DailyAdSpend {
  connectedProviders: string[];
  days: Array<{ date: string; provider: string; amount: number; unavailable: number }>;
  /** Set when the plan needs an ad channel chosen first: spend is then Unknown, not 0. */
  blocked: string | null;
  /** The channels whose spend counts, a disconnected one too. Null: only the connected ones. */
  freshness?: Array<{ provider: string; state: string; knownThrough: string | null; knownFrom?: string | null }> | null;
}
/** `today` and `timeZone`: the store's, to tell a day that was not read from a day without spend. */
export type ReadDailyAdSpend = (storeId: string, range: { from: string; to: string; today: string; timeZone: string }) => Promise<DailyAdSpend>;

export interface OverviewAdEvidence {
  /** The whole spend of the period is known. False when nothing can be known about the days, and when an account bills in another currency that has no exchange rate. */
  evidenceAvailable: boolean;
  spend: number;
  /** The known part when the whole is not known. */
  knownSpend: number | null;
  /** Why it is not whole, one per platform. Empty when it is. */
  missing: SpendGap[];
}

/** Ad spend of both periods and by day, over every connected platform. The same rule as the money statement: another currency counts at the rate of its day, and is never left out silently. */
export function overviewAdSpend(read: DailyAdSpend, windows: AnalyticsWindows) {
  // Days a channel was not read for come as unavailable rows, so with a channel on record a period without any row is a known 0: no ads ran.
  const daysChecked = !read.blocked && (read.freshness?.length ?? 0) > 0;
  const period = (window: { fromDate: string; toDate: string }): OverviewAdEvidence => {
    const rows = read.blocked ? [] : read.days.filter((d) => d.date >= window.fromDate && d.date <= window.toDate);
    const spend = Math.round(rows.reduce((sum, d) => sum + d.amount, 0) * 100) / 100;
    const complete = (rows.length > 0 || daysChecked) && rows.every((d) => d.unavailable === 0);
    const channel = (provider: string) => read.freshness?.find((c) => c.provider === provider);
    const range = { from: window.fromDate, to: window.toDate };
    const missing = read.blocked ? [adsBlockedGap()] : [...new Set(rows.filter((d) => d.unavailable > 0).map((d) => d.provider))].map((provider) => adSpendGap(provider, channel(provider), range));
    return { evidenceAvailable: complete, spend: complete ? spend : 0, knownSpend: !complete && spend > 0 ? spend : null, missing };
  };
  const byDay = new Map<string, number | null>();
  /** What was read of a day that is not whole. */
  const knownByDay = new Map<string, number>();
  for (const d of read.blocked ? [] : read.days) {
    const before = byDay.has(d.date) ? byDay.get(d.date)! : 0;
    byDay.set(d.date, before === null || d.unavailable > 0 ? null : before + d.amount);
    knownByDay.set(d.date, (knownByDay.get(d.date) ?? 0) + d.amount);
  }
  // A day every connected channel was read for and none has a row on: no ads ran, so 0. A day not read yet stays without a value.
  const readThrough = (read.freshness ?? []).filter((c) => c.state !== 'DISCONNECTED').map((c) => c.knownThrough);
  if (daysChecked && !readThrough.includes(null))
    for (const window of [windows.comparison, windows.current])
      for (let date = window.fromDate; date <= window.toDate && readThrough.every((through) => date <= through!); date = addDateDays(date, 1)) if (!byDay.has(date)) byDay.set(date, 0);
  return { current: period(windows.current), comparison: period(windows.comparison), byDay, knownByDay, sources: read.freshness?.map((c) => c.provider) ?? read.connectedProviders };
}
