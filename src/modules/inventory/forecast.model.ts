/**
 * Stock-out and reorder forecast (AHM-199). Pure functions, no database. The formulas are frozen in docs/INVENTORY_CONTRACT.md.
 *
 *   velocity (v)        units per day over the last 28 complete days the variant could be bought (AHM-197)
 *   daysOfCover         available / v
 *   stockOutDate        today + floor(available / v): the first store-local day with no stock left, at today's pace
 *   reorderPoint        ceil(v * (leadTimeDays + safetyBufferDays))
 *   position            available + the larger of incoming (what Shopify reports as arriving) and the units on ORDERED purchases
 *   reorderDate         today when position is at or below the reorder point, else today + floor((position - reorderPoint) / v)
 *
 * A number that cannot be worked out is null with the reason, never 0.
 */
import { wholeUnits } from '../../lib/suggested-units.js';
import type { DayDemand, DayStockStatus, Velocity } from './demand.model.js';
import type { VariantStock } from './inventory.model.js';

export const FORECAST_WINDOW_DAYS = 28;
/** Fewer days than this that the variant could be bought, and Metrico says "Not enough history". */
export const MIN_HISTORY_DAYS = 14;
/** A variant whose reorder date is within this many days is "reorder soon". */
export const REORDER_SOON_DAYS = 7;

export type ForecastState = 'FORECAST' | 'OUT_OF_STOCK' | 'NO_DEMAND' | 'NOT_ENOUGH_HISTORY' | 'NO_FORECAST';
export type ReorderStatus = 'REORDER_NOW' | 'REORDER_SOON' | 'OK';
export type ConfidenceLevel = 'HIGH' | 'MEDIUM' | 'LOW';

export interface ForecastPlanning {
  leadTimeDays: number;
  safetyBufferDays: number;
  /** False when the lead time or buffer is only Metrico's starting value (the merchant has not saved their own). */
  merchantConfirmed: boolean;
}

/** Units on the merchant's open purchases in Metrico. A planned purchase is not an order, so it never changes the status. */
export interface UnitsOnOrder {
  ordered: number;
  planned: number;
  /** The earliest expected arrival among the ordered purchases. Null when none has a date. */
  expectedArrivalDate: string | null;
}

export interface ForecastInput {
  today: string;
  tracked: boolean;
  stock: Pick<VariantStock, 'state' | 'reason' | 'counted'>;
  velocity: Velocity;
  /** Units per in-stock day for each of the last four weeks that has at least three such days. */
  weeklyRates: readonly number[];
  planning: ForecastPlanning;
  /** Left out when the variant is on no open purchase. */
  onOrder?: UnitsOnOrder | undefined;
  addDays: (date: string, n: number) => string;
}

export interface Confidence {
  level: ConfidenceLevel;
  reasons: string[];
}

export interface Forecast {
  state: ForecastState;
  /** Why there is no forecast, or why it is limited. Null when nothing needs saying. */
  reason: string | null;
  status: ReorderStatus | null;
  stock: { available: number; incoming: number; position: number } | null;
  /** Units on open purchases in Metrico. Present only when there are any. */
  onOrder?: UnitsOnOrder;
  unitsPerDay: number | null;
  daysOfCover: number | null;
  daysOfCoverWithIncoming: number | null;
  stockOutDate: string | null;
  stockOutDateWithIncoming: string | null;
  reorderPoint: number | null;
  daysUntilReorder: number | null;
  reorderDate: string | null;
  /** True when stock runs out sooner than a reorder placed today could arrive (cover is shorter than the lead time). */
  stockOutBeforeRestock: boolean | null;
  planning: ForecastPlanning & { coverDays: number };
  confidence: Confidence | null;
  variability: { weeks: number; weeklyCv: number | null };
  velocityState: Velocity['state'];
}

const round = (v: number, places = 1) => Math.round(v * 10 ** places) / 10 ** places;
const LEVELS: ConfidenceLevel[] = ['LOW', 'MEDIUM', 'HIGH'];
const cap = (level: ConfidenceLevel, max: ConfidenceLevel) => (LEVELS.indexOf(level) > LEVELS.indexOf(max) ? max : level);
const down = (level: ConfidenceLevel) => LEVELS[Math.max(0, LEVELS.indexOf(level) - 1)]!;

/** Units per in-stock day for each block of seven days in the window, oldest first. Blocks with fewer than three in-stock days are left out. */
export function weeklyRates(dates: readonly string[], byDate: ReadonlyMap<string, DayDemand>, statuses: ReadonlyMap<string, DayStockStatus>): number[] {
  const rates: number[] = [];
  for (let i = 0; i + 7 <= dates.length; i += 7) {
    let units = 0;
    let days = 0;
    for (const date of dates.slice(i, i + 7)) {
      if (statuses.get(date) === 'OUT_OF_STOCK') continue;
      days += 1;
      units += byDate.get(date)?.units ?? 0;
    }
    if (days >= 3) rates.push(units / days);
  }
  return rates;
}

/** Coefficient of variation (spread relative to the mean) of the weekly rates. Null with fewer than three weeks or no sales. */
export function weeklyCv(rates: readonly number[]): number | null {
  if (rates.length < 3) return null;
  const mean = rates.reduce((a, b) => a + b, 0) / rates.length;
  if (mean <= 0) return null;
  const variance = rates.reduce((a, b) => a + (b - mean) ** 2, 0) / rates.length;
  return round(Math.sqrt(variance) / mean, 2);
}

export function forecastConfidence(velocity: Velocity, cv: number | null, weeks: number, planning: ForecastPlanning): Confidence {
  const reasons: string[] = [];
  let level: ConfidenceLevel = velocity.daysCounted >= FORECAST_WINDOW_DAYS ? 'HIGH' : 'MEDIUM';
  if (level === 'MEDIUM') reasons.push(`Only ${velocity.daysCounted} days of sales history (28 is a full window).`);
  if (cv === null) {
    level = cap(level, 'MEDIUM');
    reasons.push(weeks < 3 ? 'Too few weeks with sales data to tell how steady sales are.' : 'No sales to measure how steady sales are.');
  } else if (cv > 0.75) {
    level = 'LOW';
    reasons.push(`Sales are uneven from week to week (variation ${cv}).`);
  } else if (cv > 0.35) {
    level = cap(level, 'MEDIUM');
    reasons.push(`Sales vary somewhat from week to week (variation ${cv}).`);
  }
  if (velocity.unitsCounted < 5) {
    level = 'LOW';
    reasons.push(`Only ${velocity.unitsCounted} units sold in the window, so the rate is rough.`);
  } else if (velocity.unitsCounted < 15) {
    level = cap(level, 'MEDIUM');
    reasons.push(`Only ${velocity.unitsCounted} units sold in the window.`);
  }
  if (velocity.state === 'PARTIAL' || velocity.state === 'STOCK_UNKNOWN') {
    level = down(level);
    reasons.push(velocity.reason ?? 'Stock history is incomplete, so stock-out days may be counted as sales days.');
  }
  if (!planning.merchantConfirmed) {
    level = cap(level, 'MEDIUM');
    reasons.push('The lead time and safety buffer are Metrico starting values: the merchant has not saved their own yet.');
  }
  if (reasons.length === 0) reasons.push('A full 28 days of history with steady weekly sales.');
  return { level, reasons };
}

export function forecastFor(input: ForecastInput): Forecast {
  const { velocity, planning } = input;
  const coverDays = planning.leadTimeDays + planning.safetyBufferDays;
  const weeks = input.weeklyRates.length;
  const cv = weeklyCv(input.weeklyRates);
  const empty = {
    status: null, stock: null, unitsPerDay: null, daysOfCover: null, daysOfCoverWithIncoming: null, stockOutDate: null, stockOutDateWithIncoming: null,
    reorderPoint: null, daysUntilReorder: null, reorderDate: null, stockOutBeforeRestock: null, confidence: null,
    planning: { ...planning, coverDays }, variability: { weeks, weeklyCv: cv }, velocityState: velocity.state,
    ...(input.onOrder ? { onOrder: input.onOrder } : {}),
  } as const;

  if (!input.tracked || input.stock.state !== 'KNOWN' || !input.stock.counted) {
    return { ...empty, state: 'NO_FORECAST', reason: input.stock.reason ?? 'Stock is not known for this variant, so there is nothing to forecast.' };
  }
  const available = input.stock.counted.available;
  const incoming = Math.max(0, input.stock.counted.incoming);
  const ordered = input.onOrder?.ordered ?? 0;
  // One delivery is often in both places, so the larger of the two counts, not the sum.
  const onTheWay = Math.max(incoming, ordered);
  const position = available + onTheWay;
  const stock = { available, incoming, position };
  const outNow = available <= 0;
  const enoughHistory = velocity.daysCounted >= MIN_HISTORY_DAYS && velocity.unitsPerDay !== null;

  if (!enoughHistory) {
    const days = velocity.daysCounted;
    return {
      ...empty,
      stock,
      state: outNow ? 'OUT_OF_STOCK' : 'NOT_ENOUGH_HISTORY',
      stockOutDate: outNow ? input.today : null,
      daysOfCover: outNow ? 0 : null,
      reason: `Not enough history: this variant could be bought on only ${days} of the last ${velocity.days} days (at least ${MIN_HISTORY_DAYS} are needed).${outNow ? ' It is out of stock now.' : ''}`,
    };
  }
  const v = velocity.unitsPerDay!;
  const confidence = forecastConfidence(velocity, cv, weeks, planning);
  if (v === 0) {
    return {
      ...empty,
      stock,
      unitsPerDay: 0,
      state: outNow ? 'OUT_OF_STOCK' : 'NO_DEMAND',
      stockOutDate: outNow ? input.today : null,
      daysOfCover: outNow ? 0 : null,
      confidence,
      reason: outNow ? 'It is out of stock, and it had no sales in the last 28 days, so no reorder is suggested.' : 'No sales in the last 28 days, so stock is not running down and no stock-out date is expected.',
    };
  }
  const daysOfCover = outNow ? 0 : round(available / v);
  const withIncoming = round(Math.max(position, 0) / v);
  const reorderPoint = wholeUnits(v * coverDays);
  const exactDays = position <= reorderPoint ? 0 : (position - reorderPoint) / v;
  const daysUntilReorder = round(exactDays);
  const status: ReorderStatus = position <= reorderPoint ? 'REORDER_NOW' : daysUntilReorder <= REORDER_SOON_DAYS ? 'REORDER_SOON' : 'OK';
  const stockOutDate = outNow ? input.today : input.addDays(input.today, Math.floor(available / v));
  const notes: string[] = [];
  if (incoming > 0 && ordered <= incoming) notes.push(`${incoming} units are reported as incoming. Shopify does not say when they arrive, so the stock-out date counts only what is available now and the incoming units are added to the reorder decision.`);
  if (ordered > incoming) notes.push(`${ordered === 1 ? '1 unit is' : `${ordered} units are`} on purchases marked as ordered in Metrico. ${ordered === 1 ? 'It is' : 'They are'} added to the reorder decision; the stock-out date counts only what is available now.`);
  return {
    state: outNow ? 'OUT_OF_STOCK' : 'FORECAST',
    reason: outNow ? 'It is out of stock now.' : notes.length > 0 ? notes.join(' ') : null,
    status,
    stock,
    unitsPerDay: v,
    daysOfCover,
    daysOfCoverWithIncoming: onTheWay > 0 ? withIncoming : null,
    stockOutDate,
    stockOutDateWithIncoming: onTheWay > 0 && position > 0 ? input.addDays(input.today, Math.floor(position / v)) : null,
    reorderPoint,
    daysUntilReorder,
    reorderDate: status === 'REORDER_NOW' ? input.today : input.addDays(input.today, Math.floor(exactDays + 1e-9)),
    stockOutBeforeRestock: outNow ? true : Math.floor(available / v) < planning.leadTimeDays,
    planning: { ...planning, coverDays },
    confidence,
    variability: { weeks, weeklyCv: cv },
    velocityState: velocity.state,
    ...(input.onOrder ? { onOrder: input.onOrder } : {}),
  };
}
