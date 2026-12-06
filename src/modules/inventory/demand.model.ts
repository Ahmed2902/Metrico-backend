/**
 * Demand and velocity (AHM-197). Pure functions, no database. Definitions are frozen in docs/INVENTORY_CONTRACT.md.
 *
 * Demand is units ordered, counted at order time (cancelled and test orders left out). Velocity is units per day with
 * stock-out days excluded, so a stock-out does not look like low demand.
 */
import type { StockDay } from './inventory.model.js';

export const VELOCITY_WINDOWS = [7, 28, 90] as const;
export type VelocityWindow = (typeof VELOCITY_WINDOWS)[number];

export type DayStockStatus = 'IN_STOCK' | 'OUT_OF_STOCK' | 'UNKNOWN' | 'UNTRACKED';

export interface DayDemand {
  date: string;
  units: number;
  refundedUnits: number;
  /** Null when no courier is connected. */
  refusedUnits: number | null;
}

/** What each store-local day was: in stock, out of stock (available at or below zero), unknown (not observed yet) or untracked. */
export function dayStockStatuses(tracked: boolean, series: readonly StockDay[]): Map<string, DayStockStatus> {
  const out = new Map<string, DayStockStatus>();
  for (const d of series) {
    out.set(d.date, !tracked ? 'UNTRACKED' : d.available === null ? 'UNKNOWN' : d.available <= 0 ? 'OUT_OF_STOCK' : 'IN_STOCK');
  }
  return out;
}

export type VelocityState = 'KNOWN' | 'PARTIAL' | 'STOCK_UNKNOWN' | 'NO_DAYS_IN_STOCK';

export interface WindowDemand {
  days: number;
  from: string;
  to: string;
  units: number;
  refundedUnits: number;
  refusedUnits: number | null;
}

export interface Velocity {
  days: number;
  /** Units per day over the days the variant could be bought. Null when there were no such days. */
  unitsPerDay: number | null;
  unitsCounted: number;
  daysCounted: number;
  daysOutOfStock: number;
  daysUnknown: number;
  state: VelocityState;
  /** Why the figure is partial or Unknown, in words. Null when it is known. */
  reason: string | null;
}

const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;

/** The `days` store-local dates ending at `to`, oldest first. */
export function windowDates(to: string, days: number, addDays: (date: string, n: number) => string): string[] {
  const dates: string[] = [];
  for (let i = days - 1; i >= 0; i -= 1) dates.push(addDays(to, -i));
  return dates;
}

export function windowDemand(dates: readonly string[], byDate: ReadonlyMap<string, DayDemand>, courierConnected: boolean): WindowDemand {
  let units = 0;
  let refunded = 0;
  let refused = 0;
  for (const date of dates) {
    const d = byDate.get(date);
    if (!d) continue;
    units += d.units;
    refunded += d.refundedUnits;
    refused += d.refusedUnits ?? 0;
  }
  return { days: dates.length, from: dates[0]!, to: dates[dates.length - 1]!, units, refundedUnits: refunded, refusedUnits: courierConnected ? refused : null };
}

/**
 * Units per day over the window, leaving out days the variant was out of stock (those days show no demand because
 * nothing could be bought, not because nobody wanted it). Days whose stock is not known yet are counted as in stock and
 * said so (`PARTIAL`); when no day's stock is known at all, stock-outs could not be excluded (`STOCK_UNKNOWN`).
 */
export function velocityFor(dates: readonly string[], byDate: ReadonlyMap<string, DayDemand>, statuses: ReadonlyMap<string, DayStockStatus>): Velocity {
  let unitsCounted = 0;
  let daysCounted = 0;
  let daysOut = 0;
  let daysUnknown = 0;
  let daysKnown = 0;
  for (const date of dates) {
    const status = statuses.get(date) ?? 'UNKNOWN';
    if (status === 'OUT_OF_STOCK') {
      daysOut += 1;
      continue;
    }
    if (status === 'UNKNOWN' || status === 'UNTRACKED') daysUnknown += 1;
    else daysKnown += 1;
    daysCounted += 1;
    unitsCounted += byDate.get(date)?.units ?? 0;
  }
  const base = { days: dates.length, unitsCounted, daysCounted, daysOutOfStock: daysOut, daysUnknown };
  if (daysCounted === 0) {
    return { ...base, unitsPerDay: null, state: 'NO_DAYS_IN_STOCK', reason: 'The variant was out of stock on every day of the window, so there is no demand rate to show.' };
  }
  const unitsPerDay = round(unitsCounted / daysCounted);
  if (daysKnown === 0) {
    return { ...base, unitsPerDay, state: 'STOCK_UNKNOWN', reason: 'Stock levels were not tracked for these days, so stock-outs could not be left out. Every day is counted.' };
  }
  if (daysUnknown > 0) {
    return { ...base, unitsPerDay, state: 'PARTIAL', reason: `Stock was not known on ${daysUnknown} of ${dates.length} days. Those days are counted as in stock.` };
  }
  return { ...base, unitsPerDay, state: 'KNOWN', reason: null };
}

export interface SeasonalEntry {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  expectedEffect?: string | undefined;
}

/** Brain calendar entries that overlap the demand window or start within `lookaheadDays` of today. Context only, no seasonal model. */
export function seasonalContext(entries: readonly SeasonalEntry[], windowFrom: string, today: string, lookaheadDays: number, addDays: (date: string, n: number) => string) {
  const horizon = addDays(today, lookaheadDays);
  return entries
    .filter((e) => e.endDate >= windowFrom && e.startDate <= horizon)
    .map((e) => ({
      id: e.id,
      name: e.name,
      startDate: e.startDate,
      endDate: e.endDate,
      expectedEffect: e.expectedEffect ?? null,
      timing: e.endDate < today ? ('PAST' as const) : e.startDate > today ? ('UPCOMING' as const) : ('ACTIVE' as const),
    }))
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id));
}
