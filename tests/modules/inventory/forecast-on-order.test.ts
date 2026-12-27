import { describe, expect, it, vi } from 'vitest';

import { addDateDays } from '../../../src/lib/store-dates.js';
import { forecastFor, type ForecastInput, type UnitsOnOrder } from '../../../src/modules/inventory/forecast.model.js';
import { ForecastService } from '../../../src/modules/inventory/forecast.service.js';
import { inventoryFindingDrafts } from '../../../src/modules/inventory/inventory-findings.js';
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
    const advice = orderAdvice(planned, 30, today)!;
    expect(advice).toMatchObject({ units: 0, need: 'PLACE_PLANNED', coming: 100, onTheWay: 0 });
    expect(orderReason(advice, planned, 30, today)).toBe('100 units are planned but not ordered. Place the order.');
  });
});

describe('what the buying plan says to order', () => {
  const say = (f: ReturnType<typeof run>, cover = 30) => ({ advice: orderAdvice(f, cover, today)!, text: orderReason(orderAdvice(f, cover, today)!, f, cover, today) });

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
    expect(text).toBe('100 units are already coming, so nothing more is needed. Confirm they arrive before the stock runs out.');
  });

  it('points at an order that should have arrived, because its units may be counted twice', () => {
    expect(say(run(20, 0, { ordered: 100, expectedArrivalDate: '2026-03-08' })).text).toMatch(/should have arrived is still open: mark it received/);
    expect(say(run(20, 0, { ordered: 100, expectedArrivalDate: '2026-03-12' })).text).not.toMatch(/still open/);
  });

  it('names no date, which the screen shows beside it', () => {
    const late = { expectedArrivalDate: '2026-03-08' };
    for (const f of [run(20, 0), run(20, 0, { planned: 30 }), run(20, 0, { planned: 100 }), run(20, 0, { ordered: 100, ...late }), run(200, 0, { ordered: 5, ...late })]) expect(say(f).text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it('uses the singular for one', () => {
    expect(say(run(1, 1, undefined, 1)).text).toContain('At 1 unit a day, 51 units cover the');
    expect(say(run(1, 1, undefined, 1)).text).toContain('1 is available and 1 is already coming or planned');
    expect(say(run(0, 0, undefined, 0.015)).text).toContain('1 unit covers the 14-day lead time');
    expect(say(run(20, 0, { planned: 1 })).text).toContain('Place the 1 unit already planned as well: it is not in that number.');
    expect(say(run(0, 0, { planned: 1 }, 0.015)).text).toBe('1 unit is planned but not ordered. Place the order.');
    expect(say(run(0, 1, undefined, 0.015)).text).toBe('1 unit is already coming, so nothing more is needed. Confirm it arrives before the stock runs out.');
    expect(run(20, 0, { ordered: 1 }).reason).toMatch(/^1 unit is on purchases marked as ordered in Metrico\. It is added/);
  });

  it('has nothing to say without a pace', () => {
    expect(orderAdvice(run(5, 0, undefined, 0), 30, today)).toBeNull();
  });
});

describe('the inventory findings once units are ordered', () => {
  const draftFor = (f: ReturnType<typeof run>) => inventoryFindingDrafts({ window: { from: '2026-02-10', to: '2026-03-09' }, spend: [], slowMoving: null, forecasts: [{ variantId: 'v1', product: { id: 'p1', title: 'Shirt' }, variant: { displayName: null, title: null }, unitsLast28: 56, forecast: f }] })[0]!;
  // 15 days of cover: longer than the lead time, so reorder now is raised and not the stock-out.
  const plain = 'Available plus incoming stock (30 units) is at or below the reorder point of 42 units, which covers the 14-day lead time and the 7-day safety buffer at the current pace.';

  it('reorder now keeps its exact text without purchases, with a plan, and when Shopify reports as much', () => {
    expect(draftFor(run(30, 0))).toMatchObject({ ruleId: 'inventory_reorder_now', summary: plain });
    expect(draftFor(run(30, 0)).evidence).not.toHaveProperty('unitsOrdered');
    expect(draftFor(run(30, 0, { planned: 9 })).summary).toBe(plain);
    expect(draftFor(run(30, 5, { ordered: 5 })).summary).toBe(plain.replace('30 units', '35 units'));
  });

  it('reorder now says so when ordered units and not incoming ones are counted', () => {
    const draft = draftFor(run(30, 2, { ordered: 10 }));
    expect(draft.summary).toBe(plain.replace('Available plus incoming stock (30 units)', 'Available stock plus the 10 units on purchases marked as ordered (40 units)'));
    expect(draft.evidence).toMatchObject({ unitsOrdered: 10, stockIncoming: 2 });
    expect(draftFor(run(30, 0, { ordered: 1 })).summary).toContain('plus the 1 unit on purchases');
  });

  it('stock-out before restock takes the units already ordered off its number', () => {
    const limitation = (f: ReturnType<typeof run>) => draftFor(f).limitations.find((l) => l.code === 'UNITS_ALREADY_ORDERED')?.message;
    const [before, after] = [draftFor(run(20, 0)), draftFor(run(20, 0, { ordered: 60 }))];
    expect(before.ruleId).toBe('inventory_stockout_before_restock');
    expect(limitation(run(20, 0))).toBeUndefined();
    expect(limitation(run(20, 0, { ordered: 60 }))).toMatch(/^60 units already on purchases marked as ordered are counted as coming/);
    expect(limitation(run(20, 0, { ordered: 1 }))).toMatch(/^1 unit already on purchases marked as ordered is counted as coming. Check when it arrives/);
    expect([before.decision!.change!.to, after.decision!.change!.to]).toEqual([82, orderAdvice(run(20, 0, { ordered: 60 }), 30, today)!.unitsToday]);
    // Enough is coming: nothing more is ordered, only the arrival is checked.
    const enough = draftFor(run(20, 0, { ordered: 200 }));
    expect(enough.suggestedAction).toMatch(/^Confirm that the 200 units of .* already coming arrive before 2026-03-20/);
    expect(enough.decision!.change ?? null).toBeNull();
  });
});

describe('the merchant\'s own lead time and buffer decide', () => {
  const store = (available: number, leadTimeDays: number, safetyBufferDays: number, seasons = [] as Parameters<typeof inventoryFindingDrafts>[0]['seasons']) => {
    const forecast = forecastFor({
      today, tracked: true,
      stock: { state: 'KNOWN', reason: null, counted: { onHand: available, available, committed: 0, incoming: 0 } },
      velocity: { days: 28, unitsPerDay: 2, unitsCounted: 56, daysCounted: 28, daysOutOfStock: 0, daysUnknown: 0, state: 'KNOWN', reason: null },
      weeklyRates: [2, 2.1, 1.9, 2], planning: { leadTimeDays, safetyBufferDays, merchantConfirmed: true }, addDays: addDateDays,
    } as ForecastInput);
    const drafts = inventoryFindingDrafts({
      window: { from: '2026-02-10', to: '2026-03-09' }, spend: [], slowMoving: null, seasons,
      forecasts: [{ variantId: 'v', product: { id: 'p', title: 'Mug' }, variant: { displayName: null, title: null }, unitsLast28: 56, forecast }],
    });
    return { forecast, draft: drafts[0] };
  };
  // 14 units at 2 a day last 7 days.
  it.each([
    [5, 7, 'Time to reorder', 'Order 70 units of Mug today'],
    [5, 2, 'Time to reorder', 'Order 60 units of Mug today'],
    [5, 1, 'Order in the next few days', 'Order 60 units of Mug by 2026-03-11'],
    [5, 0, 'Order in the next few days', 'Order 60 units of Mug by 2026-03-12'],
    [8, 0, 'Stock will run out before a new order could arrive', 'Order 62 units of Mug today'],
  ])('%d days to arrive, %d days of buffer, 7 days of stock: %s', (lead, buffer, title, action) => {
    const { draft, forecast } = store(14, lead, buffer);
    expect(draft!.title).toBe(title);
    expect(draft!.suggestedAction).toContain(`${action}.`);
    // The buying plan says the same number.
    expect(draft!.decision!.change!.to).toBe(orderAdvice(forecast, 30, today)!.units);
  });
  it('says nothing while the order date is further away', () => {
    expect(store(18, 5, 0).draft).toBeUndefined();
  });
  it('names a season the order has to last through, and leaves the number alone', () => {
    const season = (startDate: string) => [{ id: 's', name: 'Eid', startDate, endDate: '2026-12-31' }];
    const near = store(14, 5, 2, season('2026-03-25')).draft!;
    expect(near.limitations.find((l) => l.code === 'SEASON_AHEAD')!.message).toContain('"Eid" starts on 2026-03-25');
    expect(near.suggestedAction).toBe(store(14, 5, 2).draft!.suggestedAction);
    expect(store(14, 5, 2, season('2026-06-01')).draft!.limitations).toEqual([]);
  });
});
