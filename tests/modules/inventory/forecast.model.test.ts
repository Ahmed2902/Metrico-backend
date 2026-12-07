import { describe, expect, it } from 'vitest';

import { addDateDays } from '../../../src/lib/store-dates.js';
import type { DayDemand, DayStockStatus, Velocity } from '../../../src/modules/inventory/demand.model.js';
import { forecastConfidence, forecastFor, weeklyCv, weeklyRates, type ForecastInput } from '../../../src/modules/inventory/forecast.model.js';

const today = '2026-03-10';
const planning = { leadTimeDays: 14, safetyBufferDays: 7, merchantConfirmed: true };
const velocity = (over: Partial<Velocity> = {}): Velocity => ({ days: 28, unitsPerDay: 2, unitsCounted: 56, daysCounted: 28, daysOutOfStock: 0, daysUnknown: 0, state: 'KNOWN', reason: null, ...over });
const steady = [2, 2.1, 1.9, 2];
const input = (over: Partial<ForecastInput> & { available?: number; incoming?: number } = {}): ForecastInput => {
  const { available = 60, incoming = 0, ...rest } = over;
  return {
    today,
    tracked: true,
    stock: { state: 'KNOWN', reason: null, counted: { onHand: available, available, committed: 0, incoming } },
    velocity: velocity(),
    weeklyRates: steady,
    planning,
    addDays: addDateDays,
    ...rest,
  };
};

describe('Forecast formulas (AHM-199)', () => {
  it('days of cover, stock-out date, reorder point and reorder date from 60 units at 2 a day, 14 + 7 days', () => {
    const f = forecastFor(input());
    expect(f.state).toBe('FORECAST');
    expect(f.daysOfCover).toBe(30);
    expect(f.stockOutDate).toBe('2026-04-09');
    expect(f.reorderPoint).toBe(42); // 2 * (14 + 7)
    expect(f.planning.coverDays).toBe(21);
    expect(f.daysUntilReorder).toBe(9); // (60 - 42) / 2
    expect(f.reorderDate).toBe('2026-03-19');
    expect(f.status).toBe('OK');
    expect(f.stockOutBeforeRestock).toBe(false);
    expect(f.confidence?.level).toBe('HIGH');
  });

  it('rounds the reorder point up and floors the dates', () => {
    const f = forecastFor(input({ available: 33, velocity: velocity({ unitsPerDay: 1.3 }) }));
    expect(f.reorderPoint).toBe(28); // ceil(1.3 * 21) = ceil(27.3)
    expect(f.daysOfCover).toBe(25.4);
    expect(f.stockOutDate).toBe(addDateDays(today, 25));
  });

  it('is reorder soon within 7 days of the reorder point, reorder now at or below it', () => {
    const soon = forecastFor(input({ available: 45 }));
    expect(soon).toMatchObject({ status: 'REORDER_SOON', daysUntilReorder: 1.5, reorderDate: '2026-03-11' });
    const edge = forecastFor(input({ available: 56 })); // 7 days away
    expect(edge.status).toBe('REORDER_SOON');
    const now = forecastFor(input({ available: 42 }));
    expect(now).toMatchObject({ status: 'REORDER_NOW', reorderDate: today, daysUntilReorder: 0 });
  });

  it('flags stock that runs out before a reorder placed today could arrive', () => {
    const f = forecastFor(input({ available: 20 })); // 10 days of cover, 14 days lead time
    expect(f).toMatchObject({ status: 'REORDER_NOW', stockOutBeforeRestock: true, daysOfCover: 10 });
  });

  it('counts incoming units in the reorder decision but not in the stock-out date', () => {
    const f = forecastFor(input({ available: 20, incoming: 30 }));
    expect(f.stockOutDate).toBe('2026-03-20'); // 20 / 2 = 10 days: available only
    expect(f.daysOfCoverWithIncoming).toBe(25);
    expect(f.stockOutDateWithIncoming).toBe('2026-04-04');
    expect(f.stock).toEqual({ available: 20, incoming: 30, position: 50 });
    expect(f.status).toBe('REORDER_SOON'); // position 50 > 42, 4 days to the reorder point
    expect(f.reason).toMatch(/30 units are reported as incoming/);
    expect(forecastFor(input({ available: 20 })).daysOfCoverWithIncoming).toBeNull();
  });

  it('an out-of-stock variant with demand is reorder now, with zero days of cover', () => {
    const f = forecastFor(input({ available: 0 }));
    expect(f).toMatchObject({ state: 'OUT_OF_STOCK', status: 'REORDER_NOW', daysOfCover: 0, stockOutDate: today, stockOutBeforeRestock: true });
    expect(forecastFor(input({ available: -3 })).state).toBe('OUT_OF_STOCK'); // oversold
  });

  it('gives no forecast, with the reason, for untracked or unknown stock', () => {
    const untracked = forecastFor(input({ tracked: false, stock: { state: 'UNTRACKED', reason: 'Shopify does not track inventory for this variant, so there is no stock count.', counted: null } }));
    expect(untracked).toMatchObject({ state: 'NO_FORECAST', status: null, daysOfCover: null, reorderPoint: null, stockOutDate: null, reorderDate: null });
    expect(untracked.reason).toMatch(/does not track/);
    const none = forecastFor(input({ stock: { state: 'NO_COUNTED_LOCATION', reason: 'Its stock is only at locations that are not counted.', counted: null } }));
    expect(none.state).toBe('NO_FORECAST');
    expect(none.reason).toMatch(/not counted/);
  });

  it('says "Not enough history" with fewer than 14 days the variant could be bought', () => {
    const f = forecastFor(input({ velocity: velocity({ daysCounted: 10, daysOutOfStock: 18, unitsPerDay: 3, unitsCounted: 30 }) }));
    expect(f).toMatchObject({ state: 'NOT_ENOUGH_HISTORY', status: null, daysOfCover: null, reorderPoint: null });
    expect(f.reason).toMatch(/^Not enough history/);
    expect(forecastFor(input({ velocity: velocity({ daysCounted: 0, daysOutOfStock: 28, unitsPerDay: null, unitsCounted: 0, state: 'NO_DAYS_IN_STOCK' }) })).state).toBe('NOT_ENOUGH_HISTORY');
    expect(forecastFor(input({ available: 0, velocity: velocity({ daysCounted: 5 }) }))).toMatchObject({ state: 'OUT_OF_STOCK', status: null, stockOutDate: today });
  });

  it('no sales means no stock-out date, not infinite cover and not zero', () => {
    const f = forecastFor(input({ velocity: velocity({ unitsPerDay: 0, unitsCounted: 0 }) }));
    expect(f).toMatchObject({ state: 'NO_DEMAND', unitsPerDay: 0, daysOfCover: null, stockOutDate: null, reorderPoint: null, reorderDate: null, status: null });
    expect(forecastFor(input({ available: 0, velocity: velocity({ unitsPerDay: 0, unitsCounted: 0 }) })).state).toBe('OUT_OF_STOCK');
  });
});

describe('Confidence', () => {
  it('is high with a full, steady, well-sold history and the merchant’s own settings', () => {
    expect(forecastConfidence(velocity(), 0.05, 4, planning)).toEqual({ level: 'HIGH', reasons: ['A full 28 days of history with steady weekly sales.'] });
  });
  it('drops with a short history, uneven weeks, few units, partial stock history and starting-value settings', () => {
    expect(forecastConfidence(velocity({ daysCounted: 20 }), 0.1, 4, planning).level).toBe('MEDIUM');
    expect(forecastConfidence(velocity(), 0.5, 4, planning).level).toBe('MEDIUM');
    expect(forecastConfidence(velocity(), 0.9, 4, planning).level).toBe('LOW');
    expect(forecastConfidence(velocity(), null, 2, planning)).toMatchObject({ level: 'MEDIUM' });
    expect(forecastConfidence(velocity({ unitsCounted: 12 }), 0.1, 4, planning).level).toBe('MEDIUM');
    expect(forecastConfidence(velocity({ unitsCounted: 3 }), 0.1, 4, planning).level).toBe('LOW');
    expect(forecastConfidence(velocity({ state: 'PARTIAL', reason: 'Stock was not known on 5 of 28 days. Those days are counted as in stock.' }), 0.1, 4, planning)).toMatchObject({ level: 'MEDIUM' });
    const unconfirmed = forecastConfidence(velocity(), 0.1, 4, { ...planning, merchantConfirmed: false });
    expect(unconfirmed.level).toBe('MEDIUM');
    expect(unconfirmed.reasons.join(' ')).toMatch(/starting values/);
  });
});

describe('Weekly rates and variation', () => {
  const dates = Array.from({ length: 28 }, (_, i) => addDateDays('2026-02-10', i));
  const demand = (units: (date: string, i: number) => number) => new Map<string, DayDemand>(dates.map((d, i) => [d, { date: d, units: units(d, i), refundedUnits: 0, refusedUnits: null }]));
  const inStock = new Map<string, DayStockStatus>(dates.map((d) => [d, 'IN_STOCK']));

  it('one rate per week, leaving out days out of stock and weeks with fewer than three in-stock days', () => {
    const statuses = new Map(inStock);
    for (const d of dates.slice(0, 5)) statuses.set(d, 'OUT_OF_STOCK'); // week 1: two in-stock days: dropped
    for (const d of dates.slice(7, 9)) statuses.set(d, 'OUT_OF_STOCK'); // week 2: five days
    const rates = weeklyRates(dates, demand((_, i) => (i >= 7 && i < 14 ? 1 : 2)), statuses);
    expect(rates).toHaveLength(3);
    expect(rates[0]).toBeCloseTo(1);
    expect(rates[1]).toBeCloseTo(2);
  });

  it('coefficient of variation needs three weeks and some sales', () => {
    expect(weeklyCv([2, 2, 2, 2])).toBe(0);
    expect(weeklyCv([1, 3, 1, 3])).toBe(0.5);
    expect(weeklyCv([2, 2])).toBeNull();
    expect(weeklyCv([0, 0, 0, 0])).toBeNull();
  });
});
