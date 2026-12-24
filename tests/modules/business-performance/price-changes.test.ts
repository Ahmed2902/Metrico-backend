import { describe, expect, it } from 'vitest';

import {
  detectOrderPriceChanges,
  evaluatePriceChange,
  moneyText,
  priceChangeWindow,
  withoutRecorded,
  type OrderPriceDay,
  type PriceChange,
  type PriceChangeInput,
  type VariantDay,
} from '../../../src/modules/business-performance/price-changes.js';
import { addDateDays } from '../../../src/lib/store-dates.js';

const day = (date: string, price: number, orders = 1): OrderPriceDay => ({ variantId: 'v1', productId: 'p1', date, price, orders, firstLineId: `line-${date}-${price}` });
const change: PriceChange = { id: 'c1', variantId: 'v1', productId: 'p1', changedOn: '2026-03-10', oldPrice: 100, newPrice: 120, source: 'SHOPIFY' };
const sold = (units: number, profitPerUnit: number, over: Partial<VariantDay> = {}): VariantDay => ({
  units, refundedUnits: 0, netRevenue: units * 100, profit: units * profitPerUnit, pendingLines: 0, revenueUnknownLines: 0, costUnknownLines: 0, unplacedRefundLines: 0, listTotal: units * 100, discountTotal: 0, ...over,
});
/** The same sales on every day of a side. */
const steady = (from: string, days: number, value: VariantDay) => Array.from({ length: days }, (_, i) => [addDateDays(from, i), value] as const);

function input(before: VariantDay, after: VariantDay, over: Partial<PriceChangeInput> = {}): PriceChangeInput {
  const window = over.window ?? priceChangeWindow('2026-03-10', '2026-04-30', []);
  return {
    change, window, currency: 'EGP',
    days: new Map([...steady(window.before.from, window.days, before), ...steady(window.after.from, window.days, after)]),
    outOfStock: new Set(), firstSaleDay: null, lastSaleDay: null, firstOrderDay: '2025-01-01', adSpend: new Map(), otherUnits: new Map(), siblingChangeDays: [], ...over,
  };
}

describe('detectOrderPriceChanges', () => {
  it('reads a change once the new price holds for three orders on two days, dated on its first day', () => {
    const { changes } = detectOrderPriceChanges([day('2026-01-01', 100, 2), day('2026-01-02', 100, 2), day('2026-01-05', 120), day('2026-01-06', 120), day('2026-01-08', 120)]);
    expect(changes).toEqual([expect.objectContaining({ changedOn: '2026-01-05', oldPrice: 100, newPrice: 120, source: 'ORDERS', productId: 'p1' })]);
    expect(changes[0]!.id).toMatch(/^ord_[0-9a-f]{32}$/);
  });

  it('ignores one odd order, many orders on a single day, and a price that later orders contradict', () => {
    const base = [day('2026-01-01', 100, 2), day('2026-01-02', 100, 2)];
    expect(detectOrderPriceChanges([...base, day('2026-01-05', 1)]).changes).toEqual([]);
    expect(detectOrderPriceChanges([...base, day('2026-01-05', 80, 9)]).changes).toEqual([]);
    expect(detectOrderPriceChanges([...base, day('2026-01-05', 80, 2), day('2026-01-06', 100), day('2026-01-07', 80), day('2026-01-08', 100)]).changes).toEqual([]);
  });

  it('needs a steady price before the change, and allows both prices on the day of the change', () => {
    expect(detectOrderPriceChanges([day('2026-01-01', 100, 2), day('2026-01-05', 120, 3), day('2026-01-06', 120, 3)]).changes).toEqual([]);
    const { changes: mixed } = detectOrderPriceChanges([day('2026-01-01', 100, 2), day('2026-01-02', 100, 2), day('2026-01-05', 100), day('2026-01-05', 120), day('2026-01-06', 120, 2)]);
    expect(mixed.map((c) => c.changedOn)).toEqual(['2026-01-05']);
  });

  it('keeps ids stable, follows several changes and keeps variants apart', () => {
    const rows = [day('2026-01-01', 100, 2), day('2026-01-02', 100, 2), day('2026-01-05', 120, 2), day('2026-01-06', 120), day('2026-01-10', 90, 2), day('2026-01-11', 90)];
    const first = detectOrderPriceChanges(rows).changes;
    expect(first.map((c) => [c.oldPrice, c.newPrice])).toEqual([[100, 120], [120, 90]]);
    expect(detectOrderPriceChanges([...rows].reverse()).changes.map((c) => c.id)).toEqual(first.map((c) => c.id));
    expect(detectOrderPriceChanges(rows.map((r, i) => ({ ...r, variantId: i < 2 ? 'v1' : 'v2' }))).changes.filter((c) => c.variantId === 'v1')).toEqual([]);
  });

  it('does not date a change when more than three days passed without an order between the two prices', () => {
    const old = [day('2026-01-01', 100, 2), day('2026-01-02', 100, 2)];
    // 3, 4 and 5 January are quiet: three days, still accepted.
    expect(detectOrderPriceChanges([...old, day('2026-01-06', 120, 2), day('2026-01-07', 120)]).changes.map((c) => c.changedOn)).toEqual(['2026-01-06']);
    // Four quiet days: it changed some time between 3 and 7 January.
    const unknown = detectOrderPriceChanges([...old, day('2026-01-07', 120, 2), day('2026-01-08', 120), day('2026-01-10', 90, 2), day('2026-01-11', 90)]);
    expect(unknown.unclear.map((u) => u.changedOn)).toEqual(['2026-01-03', '2026-01-07']);
    // The next change starts from the new price, so nothing is lost after it.
    expect(unknown.changes.map((c) => [c.changedOn, c.oldPrice, c.newPrice])).toEqual([['2026-01-10', 120, 90]]);
  });

  it('drops a change when an order at the old price appears within seven days after it', () => {
    const rows = [day('2026-01-01', 100, 2), day('2026-01-02', 100, 2), day('2026-01-05', 120, 2), day('2026-01-06', 120, 2)];
    const alternating = detectOrderPriceChanges([...rows, day('2026-01-12', 100)]);
    expect(alternating.changes).toEqual([]);
    expect(alternating.unclear.map((u) => u.changedOn)).toEqual(['2026-01-05']);
    expect(detectOrderPriceChanges([...rows, day('2026-01-13', 100)]).changes.map((c) => c.changedOn)).toEqual(['2026-01-05']);
  });

  it('drops a change Shopify already recorded within three days', () => {
    const older = { ...change, id: 'ord_1', source: 'ORDERS' as const };
    expect(withoutRecorded([{ ...older, changedOn: '2026-03-07' }], [change])).toEqual([]);
    expect(withoutRecorded([{ ...older, changedOn: '2026-03-06' }], [change])).toHaveLength(1);
    expect(withoutRecorded([{ ...older, newPrice: 121 }], [change])).toHaveLength(1);
  });
});

describe('priceChangeWindow', () => {
  it('leaves the day of the change out and gives both sides the same length, up to 28 days', () => {
    expect(priceChangeWindow('2026-03-10', '2026-03-20', [])).toEqual({ days: 10, before: { from: '2026-02-28', to: '2026-03-09' }, after: { from: '2026-03-11', to: '2026-03-20' }, cutByAnotherChange: false });
    expect(priceChangeWindow('2026-03-10', '2026-06-01', []).days).toBe(28);
  });

  it('is cut by the change before or after it, whose own day is on neither side', () => {
    expect(priceChangeWindow('2026-03-10', '2026-06-01', ['2026-03-10', '2026-03-21'])).toMatchObject({ days: 10, after: { to: '2026-03-20' }, cutByAnotherChange: true });
    expect(priceChangeWindow('2026-03-10', '2026-06-01', ['2026-03-05'])).toMatchObject({ days: 4, before: { from: '2026-03-06' }, cutByAnotherChange: true });
    // A change far enough away cuts nothing.
    expect(priceChangeWindow('2026-03-10', '2026-06-01', ['2026-05-01']).cutByAnotherChange).toBe(false);
  });

  it('has no days while no complete day has passed', () => {
    const none = { days: 0, before: { from: '2026-03-10', to: '2026-03-10' }, after: { from: '2026-03-10', to: '2026-03-10' }, cutByAnotherChange: false };
    expect(priceChangeWindow('2026-03-10', '2026-03-10', [])).toEqual(none);
    expect(priceChangeWindow('2026-03-10', '2026-03-09', [])).toEqual(none);
  });
});

describe('evaluatePriceChange', () => {
  it('says better or worse from profit per day, with units and the total over the days on sale', () => {
    const better = evaluatePriceChange(input(sold(5, 20), sold(4, 40)));
    expect(better).toMatchObject({
      windowDays: 28, changePercent: 20, verdict: 'BETTER',
      before: { units: 140, inStockDays: 28, unitsPerDay: 5, netRevenue: 14_000, profitPerUnit: 20, profitPerDay: 100 },
      after: { units: 112, unitsPerDay: 4, profitPerUnit: 40, profitPerDay: 160 },
      change: { unitsPerDayPercent: -20, profitPerDay: 60, profitTotal: 1_680 },
    });
    expect(better.message).toBe('Profit is higher since the price went from EGP 100.00 to EGP 120.00: EGP 100.00 a day before and EGP 160.00 a day after.');
    expect(evaluatePriceChange(input(sold(5, 40), sold(2, 40))).verdict).toBe('WORSE');
    expect(better.message).not.toMatch(/because|caused|due to/i);
  });

  it('calls a small move, or one within ordinary noise, no clear change', () => {
    expect(evaluatePriceChange(input(sold(5, 20), sold(5, 21))).verdict).toBe('NO_CLEAR_CHANGE');
    // One unit a day over seven days each side: 1 against 1.3 profit is well inside the noise.
    const window = priceChangeWindow('2026-03-10', '2026-03-17', []);
    expect(evaluatePriceChange(input(sold(2, 10), sold(2, 11.5), { window })).verdict).toBe('NO_CLEAR_CHANGE');
  });

  it('writes money as the app does and one unit in the singular', () => {
    expect([moneyText(512.8, 'EGP'), moneyText(12_345.678, 'EGP'), moneyText(-3, 'USD'), moneyText(-0.001, 'USD')]).toEqual(['EGP 512.80', 'EGP 12,345.68', '-USD 3.00', 'USD 0.00']);
    const window = priceChangeWindow('2026-03-10', '2026-04-30', []);
    const otherUnits = new Map([...steady(window.before.from, 28, sold(0, 0)).map(([d]) => [d, 5] as const), ...steady(window.after.from, 28, sold(0, 0)).map(([d]) => [d, 1] as const)]);
    expect(evaluatePriceChange(input(sold(5, 20), sold(5, 20), { window, otherUnits })).alsoChanged).toEqual([{ key: 'STORE_DEMAND', text: 'Sales of your other products fell from 5 to 1 unit a day.' }]);
  });

  it('is too early under seven days: the sides are shown and the change is null', () => {
    const early = evaluatePriceChange(input(sold(5, 20), sold(9, 20), { window: priceChangeWindow('2026-03-10', '2026-03-16', []) }));
    expect(early).toMatchObject({ windowDays: 6, verdict: 'TOO_EARLY', before: { units: 30, inStockDays: 6 }, change: { unitsPerDayPercent: null, profitPerDay: null, profitTotal: null } });
    expect(early.message).toBe('There are 6 complete days since the change; a comparison needs 7.');
    const none = evaluatePriceChange(input(sold(5, 20), sold(5, 20), { window: priceChangeWindow('2026-03-10', '2026-03-09', []) }));
    const empty = { from: '2026-03-10', to: '2026-03-10', units: 0, inStockDays: 0, unitsPerDay: null, netRevenue: null, profitPerUnit: null, profitPerDay: null };
    expect(none).toMatchObject({ windowDays: 0, verdict: 'TOO_EARLY', before: empty, after: empty });
    const cut = evaluatePriceChange(input(sold(5, 20), sold(5, 20), { window: priceChangeWindow('2026-03-10', '2026-04-30', ['2026-03-13']) }));
    expect(cut).toMatchObject({ verdict: 'TOO_EARLY', windowDays: 2 });
    expect(cut.message).toContain('Its price changed again');
    expect(cut.alsoChanged.map((a) => a.key)).toEqual(['ANOTHER_PRICE_CHANGE']);
  });

  it('needs enough sales, but still sees sales that stopped', () => {
    const window = priceChangeWindow('2026-03-10', '2026-03-17', []);
    expect(evaluatePriceChange(input(sold(1, 20), sold(1, 20), { window })).verdict).toBe('NOT_ENOUGH_SALES');
    expect(evaluatePriceChange(input(sold(5, 20), sold(0, 0))).verdict).toBe('WORSE');
  });

  it('gives the real reason when profit is unknown, and never a number', () => {
    const known = sold(5, 20);
    const reason = (over: Partial<VariantDay>) => evaluatePriceChange(input(known, { ...known, profit: null, ...over }));
    const cost = reason({ costUnknownLines: 1 });
    expect(cost).toMatchObject({ verdict: 'COST_UNKNOWN', after: { profitPerDay: null, profitPerUnit: null, netRevenue: 14_000 }, change: { profitPerDay: null, profitTotal: null, unitsPerDayPercent: 0 } });
    expect(cost.message).toContain('product cost is missing');
    expect(reason({ netRevenue: null, revenueUnknownLines: 1 }).message).toContain('has no recorded value');
    expect(reason({ netRevenue: null, unplacedRefundLines: 1, costUnknownLines: 1 }).message).toContain('a refund that Shopify did not link to a product');
    expect(reason({ netRevenue: null, pendingLines: 1, costUnknownLines: 1 }).message).toContain('still being prepared');
  });

  it('leaves days it was out of stock, or not on sale yet, out of every rate', () => {
    const window = priceChangeWindow('2026-03-10', '2026-03-20', []);
    const empty = [['2026-03-12', sold(0, 0)], ['2026-03-13', sold(0, 0)]] as const;
    const base = input(sold(5, 20), sold(5, 20), { window });
    const r = evaluatePriceChange({ ...base, days: new Map([...base.days, ...empty]), outOfStock: new Set(['2026-03-12', '2026-03-13']), firstSaleDay: '2026-03-03' });
    expect(r.before).toMatchObject({ inStockDays: 7, units: 35, unitsPerDay: 5 });
    expect(r.after).toMatchObject({ inStockDays: 8, units: 40, unitsPerDay: 5, profitPerDay: 100 });
    expect(r.alsoChanged.map((a) => a.key)).toEqual(['OUT_OF_STOCK']);
    const soldOut = evaluatePriceChange(input(sold(5, 20), sold(0, 0), { window, outOfStock: new Set(steady('2026-03-11', 10, sold(0, 0)).map(([d]) => d)) }));
    expect(soldOut).toMatchObject({ verdict: 'NOT_ENOUGH_SALES', after: { inStockDays: 0, unitsPerDay: null, profitPerDay: null } });
  });

  it('counts a day it sold on as on sale, even when it ended the day without stock', () => {
    const window = priceChangeWindow('2026-03-10', '2026-03-20', []);
    const r = evaluatePriceChange(input(sold(5, 20), sold(5, 20), { window, outOfStock: new Set(['2026-03-12', '2026-03-13']) }));
    expect(r.after).toMatchObject({ inStockDays: 10, units: 50 });
    expect(r.alsoChanged).toEqual([]);
  });

  it('leaves the days after the variant was deleted out', () => {
    const base = input(sold(5, 20), sold(5, 20), { lastSaleDay: '2026-03-20' });
    const r = evaluatePriceChange({ ...base, days: new Map([...base.days].filter(([date]) => date <= '2026-03-20')) });
    expect(r.after).toMatchObject({ inStockDays: 10, units: 50, unitsPerDay: 5 });
    expect(r.verdict).toBe('NO_CLEAR_CHANGE');
  });

  it('compares store demand only over days with synced orders, and not at all under seven of them', () => {
    const window = priceChangeWindow('2026-03-10', '2026-04-30', []);
    const others = (from: string) => new Map(steady(from, 60, sold(0, 0)).filter(([d]) => d !== '2026-03-10').map(([d]) => [d, 10] as const));
    // Orders were synced from 1 March: nine of the 28 days before have data, at the same ten a day as after.
    const keys = (firstOrderDay: string | null, otherUnits: ReadonlyMap<string, number>) => evaluatePriceChange(input(sold(5, 20), sold(5, 20), { window, firstOrderDay, otherUnits })).alsoChanged.map((a) => a.key);
    expect(keys('2026-03-01', others('2026-03-01'))).toEqual([]);
    const halved = new Map([...others('2026-03-01')].map(([d, units]) => [d, d > '2026-03-10' ? 5 : units] as const));
    expect(keys('2026-03-03', halved)).toEqual(['STORE_DEMAND']);
    expect(keys('2026-03-04', halved)).toEqual([]);
    expect(keys(null, halved)).toEqual([]);
  });

  it('counts profit per unit over the units customers kept', () => {
    const r = evaluatePriceChange(input(sold(5, 20), { ...sold(5, 20), refundedUnits: 1, profit: 80 }));
    expect(r.after).toMatchObject({ profitPerUnit: 20, profitPerDay: 80 });
  });

  it('lists ad spend, discounts, other variants and store demand that moved, and stays silent when they did not', () => {
    const window = priceChangeWindow('2026-03-10', '2026-04-30', []);
    const series = (before: number, after: number) => new Map([...steady(window.before.from, 28, sold(0, 0)).map(([d]) => [d, before] as const), ...steady(window.after.from, 28, sold(0, 0)).map(([d]) => [d, after] as const)]);
    const quiet = evaluatePriceChange(input(sold(5, 20), sold(5, 20), { adSpend: series(100, 110), otherUnits: series(10, 11) }));
    expect(quiet.alsoChanged).toEqual([]);
    const moved = evaluatePriceChange(input(sold(5, 20), sold(5, 20, { discountTotal: 50 }), { adSpend: series(100, 150), otherUnits: series(10, 5), siblingChangeDays: [{ variantId: 'v2', changedOn: '2026-03-10' }, { variantId: 'v3', changedOn: '2025-01-01' }] }));
    expect(moved.alsoChanged).toEqual([
      { key: 'AD_SPEND', text: 'Ad spend on this product rose from EGP 100.00 to EGP 150.00 a day.' },
      { key: 'DISCOUNTS', text: 'Discounts on it rose from 0% to 10% of the listed price.' },
      { key: 'ANOTHER_PRICE_CHANGE', text: 'The price of 1 other variant of this product changed in the same days.' },
      { key: 'STORE_DEMAND', text: 'Sales of your other products fell from 10 to 5 units a day.' },
    ]);
    expect(evaluatePriceChange(input(sold(5, 20), sold(5, 20), { adSpend: null })).alsoChanged).toEqual([]);
  });
});
