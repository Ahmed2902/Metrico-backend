import { describe, expect, it } from 'vitest';

import { dayStockStatuses, seasonalContext, velocityFor, windowDates, windowDemand, type DayDemand } from '../../../src/modules/inventory/demand.model.js';
import { addDateDays } from '../../../src/lib/store-dates.js';

const demand = (entries: Array<[string, number] | [string, number, number, number | null]>) => new Map<string, DayDemand>(entries.map((e) => [e[0], { date: e[0], units: e[1], refundedUnits: e[2] ?? 0, refusedUnits: e[3] ?? null }]));
const dates = windowDates('2026-03-09', 7, addDateDays);
const day = (date: string, available: number | null) => ({ date, onHand: available, available, committed: 0, incoming: 0, locationsObserved: available === null ? 0 : 1 });

describe('demand and velocity (AHM-197)', () => {
  it('builds the window of complete days ending at the given date, oldest first', () => {
    expect(dates).toEqual(['2026-03-03', '2026-03-04', '2026-03-05', '2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09']);
  });

  it('classifies each day by the stock at its end', () => {
    const s = dayStockStatuses(true, [day('a', null), day('b', 5), day('c', 0), day('d', -2)]);
    expect([...s.values()]).toEqual(['UNKNOWN', 'IN_STOCK', 'OUT_OF_STOCK', 'OUT_OF_STOCK']);
    expect([...dayStockStatuses(false, [day('a', 5)]).values()]).toEqual(['UNTRACKED']);
  });

  it('leaves out-of-stock days so a stock-out does not look like low demand', () => {
    const byDate = demand([['2026-03-03', 3], ['2026-03-04', 3], ['2026-03-06', 2], ['2026-03-09', 5]]);
    const statuses = dayStockStatuses(true, dates.map((d) => day(d, d === '2026-03-06' || d === '2026-03-07' ? 0 : 10)));
    const v = velocityFor(dates, byDate, statuses);
    // 5 days in stock carried 11 units; the 2 units on a sold-out day and the empty day are not counted.
    expect(v).toMatchObject({ state: 'KNOWN', daysCounted: 5, daysOutOfStock: 2, unitsCounted: 11, unitsPerDay: 2.2, reason: null });
    expect(windowDemand(dates, byDate, false).units).toBe(13);
    // The naive rate would have said 13 / 7.
    expect(v.unitsPerDay).toBeGreaterThan(13 / 7);
  });

  it('counts days whose stock is not known and says so, and is Unknown about stock-outs when no day is known', () => {
    const byDate = demand([['2026-03-09', 7]]);
    const partial = velocityFor(dates, byDate, dayStockStatuses(true, dates.map((d, i) => day(d, i < 3 ? null : 10))));
    expect(partial).toMatchObject({ state: 'PARTIAL', daysUnknown: 3, daysCounted: 7 });
    expect(partial.reason).toMatch(/not known on 3 of 7 days/);
    const none = velocityFor(dates, byDate, dayStockStatuses(true, dates.map((d) => day(d, null))));
    expect(none).toMatchObject({ state: 'STOCK_UNKNOWN', unitsPerDay: 1 });
    const untracked = velocityFor(dates, byDate, dayStockStatuses(false, dates.map((d) => day(d, null))));
    expect(untracked).toMatchObject({ state: 'STOCK_UNKNOWN', daysCounted: 7 });
  });

  it('has no rate, instead of a zero, when the variant was out of stock the whole window', () => {
    const v = velocityFor(dates, demand([]), dayStockStatuses(true, dates.map((d) => day(d, 0))));
    expect(v).toMatchObject({ state: 'NO_DAYS_IN_STOCK', unitsPerDay: null, daysCounted: 0 });
    expect(v.reason).toMatch(/out of stock on every day/);
  });

  it('keeps a real zero rate as 0 when it was in stock and nobody ordered', () => {
    const v = velocityFor(dates, demand([]), dayStockStatuses(true, dates.map((d) => day(d, 10))));
    expect(v).toMatchObject({ state: 'KNOWN', unitsPerDay: 0 });
  });

  it('shows refused units only where a courier is connected, and refunded units next to demand', () => {
    const byDate = demand([['2026-03-04', 4, 1, 2], ['2026-03-05', 1, 0, 0]]);
    expect(windowDemand(dates, byDate, true)).toMatchObject({ units: 5, refundedUnits: 1, refusedUnits: 2, days: 7, from: '2026-03-03', to: '2026-03-09' });
    expect(windowDemand(dates, byDate, false)).toMatchObject({ units: 5, refusedUnits: null });
  });

  it('attaches the calendar entries around the window as context, and nothing else', () => {
    const entries = [
      { id: 'old', name: 'Old sale', startDate: '2025-11-01', endDate: '2025-11-30' },
      { id: 'past', name: 'Ramadan', startDate: '2026-02-18', endDate: '2026-03-04', expectedEffect: 'Evening orders up' },
      { id: 'now', name: 'Spring sale', startDate: '2026-03-08', endDate: '2026-03-12' },
      { id: 'soon', name: 'Eid', startDate: '2026-03-20', endDate: '2026-03-24' },
      { id: 'far', name: 'Summer', startDate: '2026-07-01', endDate: '2026-07-31' },
    ];
    const out = seasonalContext(entries, '2025-12-10', '2026-03-10', 60, addDateDays);
    expect(out.map((e) => [e.id, e.timing])).toEqual([['past', 'PAST'], ['now', 'ACTIVE'], ['soon', 'UPCOMING']]);
    expect(out[0]!.expectedEffect).toBe('Evening orders up');
    expect(out[1]!.expectedEffect).toBeNull();
  });
});
