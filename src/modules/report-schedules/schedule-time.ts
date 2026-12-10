/**
 * When a scheduled report is sent, and which period it covers (AHM-219). Pure.
 *
 * Send times are store-local wall-clock times ("Monday 08:00 in Cairo"). Each is resolved to a UTC instant on its own date, so a
 * daylight-saving change moves the UTC instant but never the local time. A time that does not exist that day (clocks jump forward
 * through it) is sent at the moment the clocks jump; a time that happens twice is sent the first time.
 * A schedule that was missed while the worker was down sends once and then continues from now; it never replays old occurrences.
 */
import { addDateDays, resolveStoreLocalInstant, storeDate } from '../../lib/store-dates.js';

export type Frequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';
export interface ScheduleTiming {
  frequency: Frequency;
  /** 1 (Monday) to 7 (Sunday). */
  weekday: number | null;
  /** 1 to 31, clamped to the length of the month. */
  dayOfMonth: number | null;
  sendHour: number;
  sendMinute: number;
}

const parts = (date: string) => date.split('-').map(Number) as [number, number, number];
export function isoWeekday(date: string): number {
  const [y, m, d] = parts(date);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return day === 0 ? 7 : day;
}
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
const pad = (n: number) => String(n).padStart(2, '0');
const dateOf = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/** Does the local date carry a send for this schedule? */
function sendsOn(timing: ScheduleTiming, date: string): boolean {
  if (timing.frequency === 'DAILY') return true;
  if (timing.frequency === 'WEEKLY') return isoWeekday(date) === timing.weekday;
  const [y, m, d] = parts(date);
  return d === Math.min(timing.dayOfMonth ?? 1, daysInMonth(y, m));
}

/** The first send strictly after `after`, in the store's time zone. */
export function nextSendAfter(timing: ScheduleTiming, timeZone: string, after: Date): Date {
  let date = addDateDays(storeDate(after, timeZone), -1);
  // A month is at most 31 days; three months always contains the next monthly send.
  for (let i = 0; i < 100; i++) {
    if (sendsOn(timing, date)) {
      const { instant } = resolveStoreLocalInstant(date, timing.sendHour, timing.sendMinute, timeZone);
      if (instant.getTime() > after.getTime()) return instant;
    }
    date = addDateDays(date, 1);
  }
  throw new Error(`Could not find the next send time in ${timeZone}`);
}

/**
 * The period a send covers, always whole completed store-local days before the send date:
 * daily is yesterday, weekly is the 7 days before the send date, monthly is the previous calendar month.
 */
export function periodFor(frequency: Frequency, dueAt: Date, timeZone: string): { from: string; to: string } {
  const sendDate = storeDate(dueAt, timeZone);
  if (frequency === 'DAILY') {
    const yesterday = addDateDays(sendDate, -1);
    return { from: yesterday, to: yesterday };
  }
  if (frequency === 'WEEKLY') {
    const to = addDateDays(sendDate, -1);
    return { from: addDateDays(to, -6), to };
  }
  const [y, m] = parts(sendDate);
  const previousYear = m === 1 ? y - 1 : y;
  const previousMonth = m === 1 ? 12 : m - 1;
  return { from: dateOf(previousYear, previousMonth, 1), to: dateOf(previousYear, previousMonth, daysInMonth(previousYear, previousMonth)) };
}

export const RETRY_BASE_MS = 5 * 60_000;
export const MAX_ATTEMPTS = 5;
/** After attempt n failed: 5, 10, 20, 40 minutes. The fifth failure is final. */
export const retryDelayMs = (attempt: number) => RETRY_BASE_MS * 2 ** Math.max(0, attempt - 1);
