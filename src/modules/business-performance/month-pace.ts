import { addDateDays } from '../../lib/store-dates.js';

/**
 * Month-to-date pace (AHM-295). Pure. For the current month in the store time zone: what happened so far and where the month
 * is heading for sales, ad spend, contribution after ads and net profit.
 *
 * Projection: what happened so far, plus the average of the completed days for the days still to come and for the part of today that is
 * left (at noon half a day: without it a store exactly on its target reads as behind every morning), shaped by a weekday factor when there are at least four weeks of history. Fixed monthly costs are counted for
 * the whole month; one-off expenses only as booked. A missing day makes the line Unknown (null), never 0.
 */
export const PACE_CONFIG = { minDays: 3, weekdayHistoryDays: 28, onPaceTolerance: 0.03 } as const;

export interface PaceDay {
  date: string;
  netRevenue: number | null;
  adSpend: number | null;
  /** VAT on the ad bills, only for a business that does not get it back. */
  adVat?: number | null;
  /** Per ad channel, when `unreadAds` is given. */
  adSpendByChannel?: Record<string, number | null>;
  contributionAfterAds: number | null;
  fixedCosts: number | null;
  oneOffExpenses: number | null;
}
/** An ad channel still being read, and the last full day whose spend was read. */
export interface UnreadAds {
  provider: string;
  knownThrough: string;
}
type DayKey = 'netRevenue' | 'adSpend' | 'contributionAfterAds';

const round = (n: number, places = 2) => Math.round(n * 10 ** places) / 10 ** places;
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const daysInMonth = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
const sum = (values: Array<number | null>): number | null => (values.some((v) => v === null) ? null : round(values.reduce<number>((s, v) => s + (v as number), 0)));

/** How much a weekday differs from the average day over the history. 1 when there is not enough history or an input is Unknown. */
function weekdayFactorsOf<T extends { date: string }>(history: readonly T[], value: (day: T) => number | null): number[] {
  const flat = [1, 1, 1, 1, 1, 1, 1];
  if (history.length < PACE_CONFIG.weekdayHistoryDays) return flat;
  const values = history.map(value);
  if (values.some((v) => v === null)) return flat;
  const mean = (values as number[]).reduce((s, v) => s + v, 0) / values.length;
  if (mean <= 0) return flat;
  return flat.map((_, wd) => {
    const same = history.filter((d) => weekday(d.date) === wd).map((d) => value(d) as number);
    return same.length >= 3 ? same.reduce((s, v) => s + v, 0) / same.length / mean : 1;
  });
}

/**
 * The daily pace every projection uses (month pace and cash forecast): what one future day is expected to bring. It is the
 * average of the completed days, shaped by how each weekday did over the history. No growth is added. Null when there is no
 * completed day or one of them is Unknown.
 */
export function dailyPace<T extends { date: string }>(completed: readonly T[], history: readonly T[], value: (day: T) => number | null): ((date: string) => number) | null {
  const done = sum(completed.map(value));
  if (done === null || completed.length === 0) return null;
  const average = done / completed.length;
  const factors = weekdayFactorsOf(history, value);
  return (date) => average * factors[weekday(date)]!;
}

function project(key: DayKey, monthDays: PaceDay[], completed: PaceDay[], history: PaceDay[], remaining: ReadonlyArray<{ date: string; share: number }>, channels: readonly UnreadAds[], adCost = 1) {
  const actual = sum(monthDays.map((d) => d[key]));
  // Ad spend of a full day that was not read yet: the day is left out of the pace, and what the unread channel still misses of its own pace is expected, never 0.
  const adsKnownThrough = channels.map((c) => c.knownThrough).sort()[0] ?? null;
  const readOnly = (days: PaceDay[]) => (adsKnownThrough === null || key === 'netRevenue' ? days : days.filter((d) => d.date <= adsKnownThrough));
  const read = readOnly(completed);
  const unread = completed.filter((d) => !read.includes(d));
  const enough = unread.length === 0 || read.length >= PACE_CONFIG.minDays;
  const pace = enough ? dailyPace(read, readOnly(history), (d) => d[key]) : null;
  let missingAds: number | null = 0;
  for (const { provider, knownThrough } of unread.length === 0 ? [] : channels) {
    const spentOn = (d: PaceDay) => d.adSpendByChannel?.[provider] ?? null;
    const channelPace = dailyPace(read, readOnly(history), spentOn);
    for (const day of unread.filter((d) => d.date > knownThrough)) {
      // The day of the last read can hold a part of its spend already.
      const known = spentOn(day);
      missingAds = missingAds === null || channelPace === null || known === null ? null : missingAds + Math.max(0, channelPace(day.date) - known);
    }
  }
  if (actual === null || pace === null || missingAds === null) return { actual, projected: null };
  const rest = remaining.reduce((s, { date, share }) => s + pace(date) * share, 0);
  return { actual, projected: round(actual + rest + (key === 'adSpend' ? missingAds : -missingAds * adCost)) };
}

/** What expenses add to this month, up to today and as a whole (AHM-324). They are known exactly, so they are not projected. */
export interface PaceExpenses {
  fixed: { soFar: number | null; month: number | null };
  oneOff: { soFar: number | null; month: number | null };
}

export type PaceStatus = 'ON_PACE' | 'AHEAD' | 'BEHIND';
const status = (projected: number, target: number): { status: PaceStatus; gap: number } => {
  const gap = round(projected - target);
  return { status: Math.abs(gap) <= target * PACE_CONFIG.onPaceTolerance ? 'ON_PACE' : gap > 0 ? 'AHEAD' : 'BEHIND', gap };
};

/**
 * `unreadAds`: the ad channels still being read and how far. Left out: every full day is known.
 * `adCost`: what 1 of ad spend costs with the VAT the business does not get back. Left out: 1.
 * `todayLeft`: the share of today that is still to come, 0 to 1. Left out: today is taken as over.
 */
export function monthPace(input: { today: string; todayLeft?: number; days: PaceDay[]; unreadAds?: readonly UnreadAds[]; adCost?: number; expenses?: PaceExpenses | null; goals: { monthlyRevenueTarget: number | null; targetMarginPercent: number | null } }) {
  const month = input.today.slice(0, 7);
  const first = `${month}-01`;
  const total = daysInMonth(month);
  const monthDays = input.days.filter((d) => d.date >= first && d.date <= input.today);
  const completed = monthDays.filter((d) => d.date < input.today);
  const history = input.days.filter((d) => d.date < input.today && d.date >= addDateDays(input.today, -PACE_CONFIG.weekdayHistoryDays));
  const elapsed = Number(input.today.slice(8, 10));
  const daysLeft = total - elapsed;
  const remaining = [{ date: input.today, share: Math.min(1, Math.max(0, input.todayLeft ?? 0)) }];
  for (let i = 1; i <= daysLeft; i++) remaining.push({ date: addDateDays(input.today, i), share: 1 });

  const base = { month, today: input.today, daysInMonth: total, daysElapsed: elapsed, daysLeft };
  if (completed.length < PACE_CONFIG.minDays) return { ...base, state: 'TOO_EARLY' as const, reason: `Too early to project: ${PACE_CONFIG.minDays} full days of the month are needed.` };

  const weekdayShaped = history.length >= PACE_CONFIG.weekdayHistoryDays;
  const sales = project('netRevenue', monthDays, completed, history, remaining, []);
  const adSpend = project('adSpend', monthDays, completed, history, remaining, input.unreadAds ?? []);
  const contribution = project('contributionAfterAds', monthDays, completed, history, remaining, input.unreadAds ?? [], input.adCost);
  const fixedSoFar = sum(monthDays.map((d) => d.fixedCosts));
  const oneOff = sum(monthDays.map((d) => d.oneOffExpenses));
  // Fixed costs are charged per day, so the whole month is what they are so far over the days so far, times the days in the month.
  // Expenses have their own payments: what they cost in the whole month is known, whatever they cost so far.
  const { expenses = null } = input;
  const wholeMonth = (soFar: number | null, part: PaceExpenses['fixed'] | undefined, rest: (old: number) => number) => {
    if (soFar === null) return null;
    if (!part) return round(rest(soFar));
    return part.soFar === null || part.month === null ? null : round(rest(soFar - part.soFar) + part.month);
  };
  const fixedMonth = wholeMonth(fixedSoFar, expenses?.fixed, (old) => (old / elapsed) * total);
  const oneOffMonth = expenses ? wholeMonth(oneOff, expenses.oneOff, (old) => old) : oneOff;
  const profitSoFar = sum(monthDays.map((d) => (d.contributionAfterAds === null || d.fixedCosts === null || d.oneOffExpenses === null ? null : d.contributionAfterAds - d.fixedCosts - d.oneOffExpenses)));
  const profitProjected = contribution.projected === null || fixedMonth === null || oneOffMonth === null ? null : round(contribution.projected - fixedMonth - oneOffMonth);

  const target = input.goals.monthlyRevenueTarget;
  const margin = sales.projected !== null && sales.projected > 0 && profitProjected !== null ? round((profitProjected / sales.projected) * 100, 1) : null;
  const marginTarget = input.goals.targetMarginPercent;
  return {
    ...base,
    state: 'PROJECTED' as const,
    weekdayAdjusted: weekdayShaped,
    sales: { actual: sales.actual, projected: sales.projected },
    adSpend: { actual: adSpend.actual, projected: adSpend.projected },
    ...(monthDays.some((d) => d.adVat !== undefined) ? { adVat: { actual: sum(monthDays.map((d) => d.adVat ?? null)) } } : {}),
    contributionAfterAds: { actual: contribution.actual, projected: contribution.projected },
    netProfit: { actual: profitSoFar, projected: profitProjected },
    target: target === null || sales.projected === null ? null : { ...status(sales.projected, target), target },
    margin: { projected: margin, target: marginTarget, gapPoints: margin !== null && marginTarget !== null ? round(margin - marginTarget, 1) : null },
    basis: 'Projection = what happened so far, plus the average of the completed days for the days still to come and the rest of today' + (weekdayShaped ? ', shaped by how each weekday usually sells' : '') + '. Fixed monthly costs are counted for the whole month.' + (expenses ? ' Expenses are counted with what they cost in the whole month.' : '') + ' It is a projection, not a result.',
  };
}
