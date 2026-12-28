import { AppError } from '../errors/app-error.js';

interface DateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export interface HistoricalDateWindow {
  fromDate: string;
  toDate: string;
  metaFrom: Date;
  metaTo: Date;
  instantFrom: Date;
  instantTo: Date;
}

/**
 * Building an Intl.DateTimeFormat is slow (about 50 microseconds) and this runs once per order on every money, customer
 * and analytics read, so one formatter is kept per time zone. A 24,000-order read spent 1.4 seconds here (AHM-229).
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

function partsAt(date: Date, timeZone: string): DateParts {
  const formatter = formatterFor(timeZone);
  const values = new Map(
    formatter
      .formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, Number(part.value)]),
  );
  return {
    year: values.get('year')!,
    month: values.get('month')!,
    day: values.get('day')!,
    hour: values.get('hour')!,
    minute: values.get('minute')!,
    second: values.get('second')!,
  };
}

function isoDate(parts: Pick<DateParts, 'year' | 'month' | 'day'>): string {
  return `${parts.year.toString().padStart(4, '0')}-${parts.month.toString().padStart(2, '0')}-${parts.day.toString().padStart(2, '0')}`;
}

export function addDateDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const value = new Date(Date.UTC(year!, month! - 1, day!));
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function offsetAt(date: Date, timeZone: string): number {
  const parts = partsAt(date, timeZone);
  const representedAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return representedAsUtc - date.getTime();
}

export function startOfStoreDate(date: string, timeZone: string): Date {
  const [year, month, day] = date.split('-').map(Number);
  const naiveUtc = new Date(Date.UTC(year!, month! - 1, day!));
  let offset = offsetAt(naiveUtc, timeZone);
  let result = new Date(naiveUtc.getTime() - offset);

  const correctedOffset = offsetAt(result, timeZone);
  if (correctedOffset !== offset) {
    offset = correctedOffset;
    result = new Date(naiveUtc.getTime() - offset);
  }
  return result;
}

function metaDate(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

export function storeDate(date: Date, timeZone: string): string {
  return isoDate(partsAt(date, timeZone));
}

export function dateWindow(fromDate: string, toDate: string, timeZone: string): HistoricalDateWindow {
  return {
    fromDate,
    toDate,
    metaFrom: metaDate(fromDate),
    metaTo: metaDate(toDate),
    instantFrom: startOfStoreDate(fromDate, timeZone),
    instantTo: new Date(startOfStoreDate(addDateDays(toDate, 1), timeZone).getTime() - 1),
  };
}

export function completedWindow(
  now: Date,
  timeZone: string,
  days: number,
  offsetDays = 0,
): HistoricalDateWindow {
  const today = storeDate(now, timeZone);
  const toDate = addDateDays(today, -1 - offsetDays);
  const fromDate = addDateDays(toDate, -(days - 1));
  return dateWindow(fromDate, toDate, timeZone);
}

/*
 * Store-local calendar and schedule boundaries (AHM-87, TZ-01..TZ-05, SYNC-07..SYNC-08).
 * Instants are always UTC; the store IANA timezone is the only authority for
 * local day/week/month boundaries and the daily sync schedule. Never derive
 * these from a fixed UTC offset.
 */

/** Every enabled daily provider sync (Shopify, Bosta, Meta, TikTok, Google Ads, FX) runs at this store-local hour. */
export const DAILY_SYNC_LOCAL_HOUR = 3;

export type LocalTimeResolution = 'exact' | 'gap-shifted' | 'repeated-first';

export interface ResolvedLocalInstant {
  instant: Date;
  resolution: LocalTimeResolution;
}

/**
 * Resolve a store-local wall-clock time on a local calendar date to a UTC instant.
 * - Nonexistent local time (DST gap): the next valid local instant, i.e. the transition instant.
 * - Repeated local time (DST overlap): the first occurrence.
 */
export function resolveStoreLocalInstant(
  date: string,
  hour: number,
  minute: number,
  timeZone: string,
): ResolvedLocalInstant {
  const [year, month, day] = date.split('-').map(Number);
  const naive = Date.UTC(year!, month! - 1, day!, hour, minute, 0);
  const DAY_MS = 86_400_000;
  const offsets = new Set([
    offsetAt(new Date(naive - DAY_MS), timeZone),
    offsetAt(new Date(naive), timeZone),
    offsetAt(new Date(naive + DAY_MS), timeZone),
  ]);
  const valid = [...offsets]
    .map((offset) => naive - offset)
    .filter((candidate) => naive - offsetAt(new Date(candidate), timeZone) === candidate)
    .sort((a, b) => a - b);

  if (valid.length > 0) {
    return {
      instant: new Date(valid[0]!),
      resolution: valid.length > 1 ? 'repeated-first' : 'exact',
    };
  }

  // Gap: bracket the transition and binary-search the first instant whose offset changed.
  const all = [...offsets].map((offset) => naive - offset).sort((a, b) => a - b);
  let low = all[0]!;
  let high = all[all.length - 1]!;
  // offsetAt works on whole seconds; floor probes so sub-second noise never looks like a transition.
  const offsetAtSecond = (ms: number) => offsetAt(new Date(Math.floor(ms / 1000) * 1000), timeZone);
  const lowOffset = offsetAtSecond(low);
  while (high - low > 1000) {
    const mid = Math.floor((low + high) / 2000) * 1000;
    if (offsetAtSecond(mid) === lowOffset) low = mid;
    else high = mid;
  }
  return { instant: new Date(high), resolution: 'gap-shifted' };
}

/** UTC instant of the 03:00 store-local daily sync for a store-local calendar date. */
export function dailySyncInstant(date: string, timeZone: string): ResolvedLocalInstant {
  return resolveStoreLocalInstant(date, DAILY_SYNC_LOCAL_HOUR, 0, timeZone);
}

/** The next daily sync instant strictly after `now`, computed from the store IANA timezone. */
export function nextDailySyncInstant(now: Date, timeZone: string): Date {
  let date = storeDate(now, timeZone);
  for (let i = 0; i < 3; i += 1) {
    const { instant } = dailySyncInstant(date, timeZone);
    if (instant.getTime() > now.getTime()) return instant;
    date = addDateDays(date, 1);
  }
  throw new Error(`Unable to compute next daily sync for ${timeZone}`);
}

function dayOfWeek(date: string): number {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, day!)).getUTCDay();
}

/** Reporting weeks run Sunday through Saturday (RPT-06, TZ-04). Returns the Sunday of the week containing `date`. */
export function startOfReportingWeek(date: string): string {
  return addDateDays(date, -dayOfWeek(date));
}

/** Sunday-through-Saturday window containing the store-local date, as inclusive local dates plus UTC bounds. */
export function reportingWeekWindow(date: string, timeZone: string): HistoricalDateWindow {
  const from = startOfReportingWeek(date);
  return dateWindow(from, addDateDays(from, 6), timeZone);
}

/** Calendar-month window containing the store-local date. */
export function reportingMonthWindow(date: string, timeZone: string): HistoricalDateWindow {
  const [year, month] = date.split('-').map(Number);
  const first = isoDate({ year: year!, month: month!, day: 1 });
  const nextFirst =
    month === 12
      ? isoDate({ year: year! + 1, month: 1, day: 1 })
      : isoDate({ year: year!, month: month! + 1, day: 1 });
  return dateWindow(first, addDateDays(nextFirst, -1), timeZone);
}

/** The range query the analytics APIs accept. Kept structural so `lib` does not import a module. */
export interface AnalyticsRangeInput {
  days: number;
  from?: string | undefined;
  to?: string | undefined;
  /** Server side only, with `from` and `to`: the period to compare with, when it is not the same number of days just before (a calendar month). */
  compareTo?: { from: string; to: string } | undefined;
}

export interface AnalyticsWindows {
  current: HistoricalDateWindow;
  comparison: HistoricalDateWindow;
  days: number;
}

function inclusiveDays(from: string, to: string): number {
  const start = new Date(`${from}T00:00:00.000Z`).getTime();
  const end = new Date(`${to}T00:00:00.000Z`).getTime();
  return Math.floor((end - start) / 86_400_000) + 1;
}

export function resolveAnalyticsWindows(
  query: AnalyticsRangeInput,
  timeZone: string,
  now = new Date(),
): AnalyticsWindows {
  if (!query.from || !query.to) {
    const current = completedWindow(now, timeZone, query.days);
    return {
      current,
      comparison: completedWindow(now, timeZone, query.days, query.days),
      days: query.days,
    };
  }

  const days = inclusiveDays(query.from, query.to);
  if (days < 1 || days > 365) {
    throw new AppError('Analytics range must be between 1 and 365 days', 400, 'INVALID_DATE_RANGE');
  }

  const current = dateWindow(query.from, query.to, timeZone);
  const comparisonTo = query.compareTo?.to ?? addDateDays(query.from, -1);
  const comparisonFrom = query.compareTo?.from ?? addDateDays(comparisonTo, -(days - 1));
  return {
    current,
    comparison: dateWindow(comparisonFrom, comparisonTo, timeZone),
    days,
  };
}

/** What a period is compared with: the days just before it, or the same dates one year earlier. */
export const COMPARE_WITH = ['previous', 'year'] as const;
export type CompareWith = (typeof COMPARE_WITH)[number];

/** 29 February has no day a year earlier, so it becomes the 28th. */
function yearBefore(date: string): string {
  const moved = `${String(Number(date.slice(0, 4)) - 1).padStart(4, '0')}${date.slice(4)}`;
  return moved.endsWith('-02-29') ? moved.replace(/29$/, '28') : moved;
}

export function comparisonRange(from: string, to: string, compareWith: CompareWith = 'previous'): { from: string; to: string } {
  if (compareWith === 'year') return { from: yearBefore(from), to: yearBefore(to) };
  return { from: addDateDays(from, -inclusiveDays(from, to)), to: addDateDays(from, -1) };
}
