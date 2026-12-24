import { describe, expect, it, vi } from 'vitest';

import { addDateDays } from '../../../src/lib/store-dates.js';
import { forecastFor, type ForecastInput, type UnitsOnOrder } from '../../../src/modules/inventory/forecast.model.js';
import { ForecastService } from '../../../src/modules/inventory/forecast.service.js';
import { orderAdvice, orderReason } from '../../../src/modules/inventory/order-advice.js';

const today = '2026-03-10';
const run = (available: number, incoming: number, onOrder?: Partial<UnitsOnOrder>, unitsPerDay = 2) =>
  forecastFor({
    today,
    tracked: true,
    stock: { state: 'KNOWN', reason: null, counted: { onHand: available, available, committed: 0, incoming } },
    velocity: { days: 28, unitsPerDay, unitsCounted: unitsPerDay * 28, daysCounted: 28, daysOutOfStock: 0, daysUnknown: 0, state: 'KNOWN', reason: null },
    weeklyRates: [2, 2.1, 1.9, 2],
    planning: { leadTimeDays: 14, safetyBufferDays: 7, merchantConfirmed: true },
    addDays: addDateDays,
    ...(onOrder ? { onOrder: { ordered: 0, planned: 0, expectedArrivalDate: null, ...onOrder } } : {}),
  } as ForecastInput);

// What the forecast answered before purchases existed, field by field.
const common = { planning: { leadTimeDays: 14, safetyBufferDays: 7, merchantConfirmed: true, coverDays: 21 }, variability: { weeks: 4, weeklyCv: 0.04 }, velocityState: 'KNOWN' };
const steady = { level: 'HIGH', reasons: ['A full 28 days of history with steady weekly sales.'] };

describe('a store with no purchase recorded', () => {
  it('gets exactly the forecast it had before', () => {
    expect(run(20, 30)).toStrictEqual({
      ...common, state: 'FORECAST', status: 'REORDER_SOON', stock: { available: 20, incoming: 30, position: 50 }, unitsPerDay: 2, daysOfCover: 10, daysOfCoverWithIncoming: 25, stockOutDate: '2026-03-20', stockOutDateWithIncoming: '2026-04-04',
      reorderPoint: 42, daysUntilReorder: 4, reorderDate: '2026-03-14', stockOutBeforeRestock: true, confidence: steady,
      reason: '30 units are reported as incoming. Shopify does not say when they arrive, so the stock-out date counts only what is available now and the incoming units are added to the reorder decision.',
    });
    expect(run(20, 0)).toStrictEqual({
      ...common, state: 'FORECAST', reason: null, status: 'REORDER_NOW', stock: { available: 20, incoming: 0, position: 20 }, unitsPerDay: 2, daysOfCover: 10, daysOfCoverWithIncoming: null, stockOutDate: '2026-03-20', stockOutDateWithIncoming: null,
      reorderPoint: 42, daysUntilReorder: 0, reorderDate: today, stockOutBeforeRestock: true, confidence: steady,
    });
    expect(run(5, 0, undefined, 0)).toStrictEqual({
      ...common, state: 'NO_DEMAND', status: null, stock: { available: 5, incoming: 0, position: 5 }, unitsPerDay: 0, daysOfCover: null, daysOfCoverWithIncoming: null, stockOutDate: null, stockOutDateWithIncoming: null,
      reorderPoint: null, daysUntilReorder: null, reorderDate: null, stockOutBeforeRestock: null, confidence: { level: 'LOW', reasons: ['Only 0 units sold in the window, so the rate is rough.'] },
      reason: 'No sales in the last 28 days, so stock is not running down and no stock-out date is expected.',
    });
  });

  it('gets no purchase key and no extra note from the service', async () => {
    const facts = {
      context: { today, to: '2026-03-09', dates28: Array.from({ length: 28 }, (_, i) => addDateDays('2026-02-10', i)), store: { ianaTimezone: 'UTC' } },
      entries: [],
      total: 1,
      rows: [{ row: { variantId: 'v1', productId: 'p1', productTitle: 'Shirt', productStatus: 'ACTIVE', variantTitle: 'Default Title', displayName: null, sku: null, units28: 0 }, tracked: true, byDate: new Map(), statuses: new Map(), stock: { state: 'KNOWN', reason: null, counted: { onHand: 5, available: 5, committed: 0, incoming: 0 } } }],
    };
    const field = (value: unknown) => ({ value, source: 'STORE', merchantConfirmed: true });
    const planning = { resolveMany: async () => new Map([['v1', { leadTimeDays: field(14), safetyBufferDays: field(7), supplierName: field(null), coverDays: 21 }]]) };
    const unitsOnOrder = vi.fn().mockResolvedValue(new Map());
    const repository = { replaceDay: vi.fn(), history: vi.fn(), latest: vi.fn().mockResolvedValue(null) };
    const service = (orders: typeof unitsOnOrder) => new ForecastService({ facts: async () => facts } as never, planning as never, repository as never, { unitsOnOrder: orders });
    const before = await service(unitsOnOrder).list('s1', { includeNoDemand: 'true' });
    expect(unitsOnOrder).toHaveBeenCalledWith('s1', ['v1']);
    expect(before.items[0]!.forecast).not.toHaveProperty('onOrder');
    expect(JSON.stringify(before.notes)).not.toMatch(/purchase/i);
    const after = await service(vi.fn().mockResolvedValue(new Map([['v1', { ordered: 3, planned: 0, expectedArrivalDate: null }]]))).list('s1', { includeNoDemand: 'true' });
    expect(after.items[0]!.forecast.onOrder).toEqual({ ordered: 3, planned: 0, expectedArrivalDate: null });
    expect(after.notes).toHaveLength(before.notes.length + 1);
  });
});

describe('units on purchases', () => {
  it('ordered units take a variant out of reorder now and move the reorder date, but not the stock-out date', () => {
    const f = run(20, 0, { ordered: 60 });
    expect(f).toMatchObject({ status: 'OK', stock: { available: 20, incoming: 0, position: 80 }, daysUntilReorder: 19, reorderDate: '2026-03-29', stockOutDate: '2026-03-20', stockOutBeforeRestock: true });
    expect(f.reason).toMatch(/60 units are on purchases marked as ordered/);
  });

  it('counts one delivery once when Shopify reports it as incoming too', () => {
    expect(run(20, 60, { ordered: 60 }).stock!.position).toBe(80);
    expect(run(20, 60, { ordered: 40 }).stock!.position).toBe(80);
  });

  it('a planned purchase changes nothing but the quantity: the variant stays reorder now', () => {
    const planned = run(20, 0, { planned: 100 });
    const { onOrder, ...rest } = planned;
    expect(rest).toStrictEqual(run(20, 0));
    expect(onOrder).toEqual({ ordered: 0, planned: 100, expectedArrivalDate: null });
    const advice = orderAdvice(planned, 30)!;
    expect(advice).toMatchObject({ units: 0, need: 'PLACE_PLANNED', coming: 100, onTheWay: 0 });
    expect(orderReason(advice, planned, 30, today)).toBe('100 units are planned but not ordered. Place the order by 2026-03-10.');
  });
});

describe('what the buying plan says to order', () => {
  const say = (f: ReturnType<typeof run>, cover = 30) => ({ advice: orderAdvice(f, cover)!, text: orderReason(orderAdvice(f, cover)!, f, cover, today) });

  it('names the units and what they cover', () => {
    const { advice, text } = say(run(20, 0));
    expect(advice).toMatchObject({ units: 82, need: 'ORDER', needed: 102 });
    expect(text).toContain('102 units cover the 14-day lead time, the 7-day safety buffer and 30 days after that; 20 are available and 0 are already coming');
  });

  it('asks for the rest when a plan is not enough, and for the plan to be placed', () => {
    const { advice, text } = say(run(20, 0, { planned: 30 }));
    expect(advice.units).toBe(52);
    expect(text).toContain('Place the 30 units already planned as well');
  });

  it('says to confirm the delivery when enough is on its way', () => {
    const { advice, text } = say(run(20, 0, { ordered: 100 }));
    expect(advice).toMatchObject({ units: 0, need: 'COMING' });
    expect(text).toBe('100 units are already coming, so nothing more is needed. Confirm they arrive before 2026-03-20.');
  });

  it('points at an order that should have arrived, because its units may be counted twice', () => {
    expect(say(run(20, 0, { ordered: 100, expectedArrivalDate: '2026-03-08' })).text).toMatch(/expected on 2026-03-08 is still open: mark it received/);
    expect(say(run(20, 0, { ordered: 100, expectedArrivalDate: '2026-03-12' })).text).not.toMatch(/still open/);
  });

  it('has nothing to say without a pace', () => {
    expect(orderAdvice(run(5, 0, undefined, 0), 30)).toBeNull();
  });
});
