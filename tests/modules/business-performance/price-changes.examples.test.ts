import { describe, expect, it } from 'vitest';
import { addDateDays, storeDate } from '../../../src/lib/store-dates.js';
import { detectOrderPriceChanges, evaluatePriceChange, priceChangeWindow, type OrderPriceDay, type PriceChangeInput, type VariantDay } from '../../../src/modules/business-performance/price-changes.js';
import { resolveLineEconomics } from '../../../src/modules/costs/line-economics.js';

const vd = (units: number, profit: number | null, over: Partial<VariantDay> = {}): VariantDay => ({ units, refundedUnits: 0, netRevenue: units * 100, profit, pendingLines: 0, revenueUnknownLines: 0, costUnknownLines: 0, unplacedRefundLines: 0, listTotal: units * 100, discountTotal: 0, ...over });
const run = (n: number, before: (i: number) => VariantDay, after: (i: number) => VariantDay, over: Partial<PriceChangeInput> = {}, prices = [100, 120]) => {
  const window = priceChangeWindow('2026-03-10', addDateDays('2026-03-10', n), []);
  const days = new Map<string, VariantDay>();
  // The window can be shorter than n: it is cut to whole weeks.
  for (let i = 0; i < window.days; i += 1) {
    days.set(addDateDays(window.before.from, i), before(i));
    days.set(addDateDays(window.after.from, i), after(i));
  }
  // Nothing was cancelled here, so every unit ordered was sold.
  const outcomes = new Map([...days].map(([date, d]) => [date, { orderedUnits: d.units, removedUnits: d.refundedUnits, lostUnits: d.refundedUnits }] as const));
  return evaluatePriceChange({ change: { id: 'c', variantId: 'v', productId: 'p', changedOn: '2026-03-10', oldPrice: prices[0]!, newPrice: prices[1]!, source: 'SHOPIFY' }, window, currency: 'EGP', days, outOfStock: new Set(), firstSaleDay: null, lastSaleDay: null, firstOrderDay: null, adSpend: null, otherUnits: new Map(), siblingChangeDays: [], outcomes, ...over });
};
const o = (date: string, price: number, orders = 2): OrderPriceDay => ({ variantId: 'v', productId: 'p', date, price, orders, firstLineId: `${date}-${price}` });

/**
 * Worked out by hand from the contract, not copied from the code. Values that changed when the rules became whole weeks and two
 * standard errors carry their working beside them.
 */
describe('hand-worked examples', () => {
  it.each([
    ['2026-03-31', 0, '2026-03-31', '2026-03-31', '2026-03-31', '2026-03-31'],
    ['2026-03-25', 5, '2026-03-20', '2026-03-24', '2026-03-26', '2026-03-30'],
    ['2026-03-24', 6, '2026-03-18', '2026-03-23', '2026-03-25', '2026-03-30'],
    // 27 complete days are 3 whole weeks: 21. 3 March - 21 = 10 February (2026 has a 28-day February); 3 March + 21 = 24 March.
    ['2026-03-03', 21, '2026-02-10', '2026-03-02', '2026-03-04', '2026-03-24'],
    ['2026-02-19', 28, '2026-01-22', '2026-02-18', '2026-02-20', '2026-03-19'],
  ])('window of a change on %s, today 2026-03-31', (on, days, bf, bt, af, at) => {
    expect(priceChangeWindow(on, '2026-03-30', [])).toMatchObject({ days, before: { from: bf, to: bt }, after: { from: af, to: at } });
  });
  it('is cut by an earlier and by a later change', () => {
    // 9 to 18 February is 10 days, one whole week: 19 - 7 = 12 February, 19 + 7 = 26 February.
    expect(priceChangeWindow('2026-02-19', '2026-03-30', ['2026-02-08'])).toMatchObject({ days: 7, before: { from: '2026-02-12' }, after: { to: '2026-02-26' } });
    expect(priceChangeWindow('2026-02-19', '2026-03-30', ['2026-03-06'])).toMatchObject({ days: 14, before: { from: '2026-02-05' }, after: { to: '2026-03-05' } });
  });
  it('rates per sellable day', () => {
    const out = new Set(['2026-03-15', '2026-03-16', '2026-03-17', '2026-03-18']); // after days 4..7
    const closed = (i: number) => i >= 4 && i <= 7;
    const side = (f: (i: number) => number, over = {}) => run(14, () => vd(2, 20), (i) => vd(f(i), f(i) * 10), over).after;
    expect(side((i) => (closed(i) ? 0 : i < 4 ? 3 : i < 12 ? 3 : 2), { outOfStock: out })).toMatchObject({ units: 28, inStockDays: 10, unitsPerDay: 2.8 });
    expect(side((i) => (i === 4 ? 1 : closed(i) ? 0 : i === 0 ? 2 : i < 12 ? 3 : 2), { outOfStock: out })).toMatchObject({ units: 28, inStockDays: 11, unitsPerDay: 2.55 });
    expect(side(() => 2)).toMatchObject({ units: 28, inStockDays: 14, unitsPerDay: 2 }); // CONTINUE: the service passes no stock-out days
    expect(side((i) => (i < 7 ? 2 : 0), { lastSaleDay: '2026-03-17' })).toMatchObject({ units: 14, inStockDays: 7, unitsPerDay: 2 });
  });
  it('profit with a discount and a partial refund', () => {
    const line = resolveLineEconomics({ orderId: 'o', currency: 'EGP', cancelledAt: null, fulfillmentStatus: 'FULFILLED', refundsWithoutLines: [], lines: [{ lineId: 'l', productId: 'p', variantId: 'v', title: 'T', sku: null, quantity: 2, currentQuantity: 1, originalTotal: 240, discountedTotal: 216, unitCost: 40, costSource: null, costVersionId: null, refunds: [{ refundId: 'r', quantity: 1, subtotal: 108, tax: null, restocked: true, restockType: 'RETURN' }] }] }).lines[0]!;
    expect([line.revenue.net, line.cogs.net]).toEqual([108, 40]);
    const list = { listTotal: 240, discountTotal: 24 };
    const r = run(10, () => vd(3, 180), (i) => (i === 0 ? vd(2, 68, { ...list, netRevenue: 108, refundedUnits: 1 }) : vd(2, 136, { ...list, netRevenue: 216 })));
    // 10 complete days are one whole week, so 7 days a side.
    // Before: 7 x 3 = 21 units, 2100 revenue, 7 x 180 = 1260 profit, 60 a unit, 180 a day.
    // After: 14 units. Revenue 108 + 6 x 216 = 1404. Profit 68 + 6 x 136 = 884; 884 / 13 kept = 68; 884 / 7 = 126.29 a day.
    // Change: 2 against 3 a day = -33.3%; 126.286 - 180 = -53.71 a day; 884 - 1260 = -376 in all.
    // Two standard errors: 2 x sqrt((60 x 60 x 21 + 68 x 68 x 14) / 49) = 2 x sqrt(140336 / 49) = 2 x 53.5 = 107, more than 53.71.
    expect(r).toMatchObject({
      changePercent: 20, verdict: 'NO_CLEAR_CHANGE',
      before: { units: 21, netRevenue: 2100, profitPerUnit: 60, profitPerDay: 180 },
      after: { units: 14, netRevenue: 1404, profitPerUnit: 68, profitPerDay: 126.29 },
      change: { unitsPerDayPercent: -33.3, profitPerDay: -53.71, profitTotal: -376 },
    });
  });
  it('unknown is null, never 0', () => {
    // One whole week of the 10 days: 7 x 3 x 100 = 2100.
    expect(run(10, () => vd(3, 180), () => vd(3, null, { netRevenue: null, revenueUnknownLines: 1 }))).toMatchObject({ verdict: 'COST_UNKNOWN', after: { netRevenue: null, profitPerUnit: null, profitPerDay: null }, change: { profitPerDay: null, profitTotal: null } });
    expect(run(10, () => vd(3, 180), () => vd(3, null, { costUnknownLines: 1 }))).toMatchObject({ verdict: 'COST_UNKNOWN', after: { netRevenue: 2100, profitPerDay: null } });
  });
  it.each([[100, 120, 20], [100, 80, -20], [30, 40, 33.3]])('%d to %d is %d%%', (a, b, pct) => {
    expect(run(10, () => vd(3, 180), () => vd(3, 180), {}, [a, b]).changePercent).toBe(pct);
  });
  it.each([['2026-01-15T21:30:00Z', '2026-01-15'], ['2026-01-15T22:30:00Z', '2026-01-16'], ['2026-07-15T20:30:00Z', '2026-07-15'], ['2026-07-15T21:30:00Z', '2026-07-16']])('%s is %s in Cairo', (at, day) => {
    expect(storeDate(new Date(at), 'Africa/Cairo')).toBe(day);
  });
  it('verdict limits', () => {
    const profit = (p: number) => run(28, () => vd(100, 100), () => vd(100, p)).verdict;
    expect([109.9, 110, 90.1, 90].map(profit)).toEqual(['NO_CLEAR_CHANGE', 'BETTER', 'NO_CLEAR_CHANGE', 'WORSE']);
    const noise = (perUnit: number) => run(7, () => vd(2, 20), () => vd(2, 2 * perUnit)).verdict;
    // 14 units on each side in 7 days, 10 a unit before and p after. The difference is 2p - 20 a day, two standard errors are
    // 2 x sqrt((100 + p x p) x 14 / 49). They are equal at p x p - 28p + 100 = 0, so at p = 14 + sqrt(96) = 23.798.
    // 14.8 was enough for one standard error (9.6 against 9.55); two need 19.1.
    expect([14.7, 14.8, 23.7, 23.8].map(noise)).toEqual(['NO_CLEAR_CHANGE', 'NO_CLEAR_CHANGE', 'NO_CLEAR_CHANGE', 'BETTER']);
    const ten = (i: number) => vd(i < 3 ? 2 : 1, i < 3 ? 20 : 10);
    const nine = (i: number) => vd(i < 2 ? 2 : 1, i < 2 ? 20 : 10);
    expect([run(7, ten, nine).verdict, run(7, ten, ten).verdict]).toEqual(['NOT_ENOUGH_SALES', 'NO_CLEAR_CHANGE']);
    const closed = (n: number) => run(7, () => vd(2, 20), (i) => (i < n ? vd(0, 0) : vd(3, 30)), { outOfStock: new Set(Array.from({ length: n }, (_, i) => addDateDays('2026-03-11', i))) }).verdict;
    // 5 days on sale are judged: 30 against 20 a day is 10, two standard errors are 2 x sqrt(100 x 14 / 49 + 100 x 15 / 25) = 18.8.
    expect([closed(3), closed(2)]).toEqual(['NOT_ENOUGH_SALES', 'NO_CLEAR_CHANGE']);
    expect([run(6, () => vd(5, 50), () => vd(9, 90)).verdict, run(7, () => vd(5, 50), () => vd(9, 90)).verdict]).toEqual(['TOO_EARLY', 'BETTER']);
  });
  it('changes read from orders', () => {
    const old = [o('2026-01-01', 100), o('2026-01-02', 100)];
    expect(detectOrderPriceChanges([...old, o('2026-01-03', 80, 1)]).changes).toEqual([]);
    expect(detectOrderPriceChanges([...old, o('2026-01-06', 120), o('2026-01-07', 120)]).changes.map((c) => c.changedOn)).toEqual(['2026-01-06']);
    expect(detectOrderPriceChanges([...old, o('2026-01-07', 120), o('2026-01-08', 120)]).changes).toEqual([]);
  });
  it('M1: one late order at the old price does not make a second, wrongly dated change', () => {
    const rows = [o('2026-01-01', 100), o('2026-01-02', 100), o('2026-01-05', 120), o('2026-01-06', 120), o('2026-01-12', 100, 1), o('2026-01-13', 120), o('2026-01-14', 120)];
    expect(detectOrderPriceChanges(rows).changes).toEqual([]);
    // The same with orders every day at the new price: nothing is dated on 12 January either.
    const steady = ['05', '06', '07', '08', '09', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22'].map((d) => o(`2026-01-${d}`, 120));
    expect(detectOrderPriceChanges([...rows.slice(0, 2), ...steady, o('2026-01-12', 100, 1)]).changes).toEqual([]);
  });
});
