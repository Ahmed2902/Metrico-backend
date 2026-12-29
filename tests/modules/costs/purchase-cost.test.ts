import { describe, expect, it } from 'vitest';

import { resolveUnitCogs, type OverrideRow } from '../../../src/modules/costs/cost-resolver.js';
import { landedUnitCosts, purchaseCostRows, type PurchaseCostInput, type ReceivedPurchase } from '../../../src/modules/costs/purchase-cost.js';

const at = (day: string) => new Date(`${day}T00:00:00.000Z`);
const line = (over: Partial<ReceivedPurchase['lines'][number]> = {}) => ({ id: 'l1', variantId: 'v', productId: 'p', units: 100, unitCost: 100, stockBefore: null, ...over });
const order = (day: string, over: Partial<ReceivedPurchase> = {}): ReceivedPurchase => ({ id: day, currencyCode: 'EGP', costsFrom: at(day), recordedAt: at(day), vatAmount: null, freightAmount: null, customsAmount: null, lines: [line({ id: `line-${day}` })], ...over });
const typed = (amount: number, over: Partial<OverrideRow> = {}): OverrideRow => ({ id: 'typed', scopeType: 'VARIANT', scopeId: 'v', amount, currencyCode: 'EGP', effectiveFrom: at('2026-01-01'), effectiveUntil: null, createdAt: at('2026-01-01'), ...over });
const input = (purchases: ReceivedPurchase[], over: Partial<PurchaseCostInput> = {}): PurchaseCostInput => ({ purchases, currency: 'EGP', withoutVat: false, vatPercent: null, overrides: [], shopifyCosts: [], ...over });
const amounts = (i: PurchaseCostInput) => purchaseCostRows(i).map((r) => r.amount);
const costOn = (day: string, i: PurchaseCostInput) => resolveUnitCogs({ variantId: 'v', productId: 'p' }, { at: at(day), currency: 'EGP', overrides: i.overrides, shopifyCosts: i.shopifyCosts, purchaseCosts: purchaseCostRows(i) });

describe('one unit with its share of freight and customs', () => {
  it('10,000 of goods and 1,000 of freight for 100 units is 110 each', () => {
    expect(landedUnitCosts(order('2026-03-01', { freightAmount: 700, customsAmount: 300 }))).toEqual([110]);
  });
  it('is shared by the value of the lines, and adds up to the bill', () => {
    const lines = [line({ units: 10, unitCost: 300 }), line({ units: 70, unitCost: 100 })];
    const landed = landedUnitCosts({ lines, freightAmount: 500, customsAmount: null });
    expect(landed).toEqual([315, 105]);
    expect(landed[0]! * 10 + landed[1]! * 70).toBe(10_500);
  });
  it('free goods share a freight bill by the piece', () => {
    expect(landedUnitCosts({ lines: [line({ units: 4, unitCost: 0 }), line({ units: 6, unitCost: 0 })], freightAmount: 50, customsAmount: null })).toEqual([5, 5]);
  });
  it('is not known for any line when freight cannot be shared, and only for the line without a price otherwise', () => {
    const lines = [line(), line({ unitCost: null })];
    expect(landedUnitCosts({ lines, freightAmount: 10, customsAmount: null })).toEqual([null, null]);
    expect(landedUnitCosts({ lines, freightAmount: null, customsAmount: null })).toEqual([100, null]);
  });
});

describe('what a unit costs after stock arrived', () => {
  it('averages with the stock that was left: 50 at 110 and 50 at 130 is 120', () => {
    const orders = [order('2026-03-01', { lines: [line({ units: 50, unitCost: 110 })] }), order('2026-04-01', { lines: [line({ units: 50, unitCost: 130, stockBefore: 50 })] })];
    expect(amounts(input(orders))).toEqual([110, 120]);
    // The order in which they are read does not matter.
    expect(amounts(input([...orders].reverse()))).toEqual([110, 120]);
  });
  it('averages the first order with the product cost, and counts alone when the stock or its cost is not known', () => {
    const lines = [line({ units: 30, unitCost: 130, stockBefore: 10 })];
    expect(amounts(input([order('2026-03-01', { lines })], { overrides: [typed(90)] }))).toEqual([120]);
    expect(amounts(input([order('2026-03-01', { lines })]))).toEqual([130]);
    expect(amounts(input([order('2026-03-01', { lines: [line({ unitCost: 130 })] })], { overrides: [typed(90)] }))).toEqual([130]);
    expect(amounts(input([order('2026-03-01', { lines: [line({ unitCost: 130, stockBefore: 0 })] })], { overrides: [typed(90)] }))).toEqual([130]);
  });
  it('puts two lines of one product together, and two orders of one day', () => {
    expect(amounts(input([order('2026-03-01', { lines: [line({ units: 10, unitCost: 100 }), line({ id: 'l2', units: 30, unitCost: 120 })] })]))).toEqual([115]);
    const same = [order('2026-03-01', { id: 'a', lines: [line({ units: 10, unitCost: 100, stockBefore: 0 })] }), order('2026-03-01', { id: 'b', recordedAt: at('2026-03-02'), lines: [line({ units: 30, unitCost: 120, stockBefore: 0 })] })];
    expect(amounts(input(same))).toEqual([100, 115]);
    expect(costOn('2026-03-05', input(same)).unitCost).toBe(115);
  });
  it('leaves an earlier sale alone, and products and currencies it does not know', () => {
    const i = input([order('2026-03-01')], { overrides: [typed(80)] });
    expect(costOn('2026-02-28', i)).toMatchObject({ unitCost: 80, source: 'MANUAL' });
    expect(costOn('2026-03-01', i)).toMatchObject({ unitCost: 100, source: 'STOCK_ORDER', versionId: 'line-2026-03-01' });
    expect(amounts(input([order('2026-03-01', { currencyCode: 'USD' }), order('2026-03-01', { lines: [line({ variantId: null }), line({ unitCost: null })] })]))).toEqual([]);
  });
  it('gives way to a product cost typed after it, from the day that cost starts', () => {
    const correction = typed(95, { id: 'fix', effectiveFrom: at('2026-03-10'), createdAt: at('2026-03-10') });
    const i = input([order('2026-03-01')], { overrides: [typed(80, { effectiveUntil: at('2026-03-10') }), correction] });
    expect(costOn('2026-03-05', i).unitCost).toBe(100);
    expect(costOn('2026-03-10', i)).toMatchObject({ unitCost: 95, source: 'MANUAL' });
    // The next order counts again, averaged with stock at the corrected cost.
    const next = { ...i, purchases: [...i.purchases, order('2026-04-01', { lines: [line({ units: 10, unitCost: 105, stockBefore: 10 })] })] };
    expect(costOn('2026-04-02', next).unitCost).toBe(100);
  });
  it('is without the VAT a business gets back: the invoice says how much, else the rate of the product costs', () => {
    const invoice = order('2026-03-01', { vatAmount: 1_400, freightAmount: 1_400, lines: [line()] });
    expect(amounts(input([invoice], { withoutVat: true, vatPercent: 14 }))).toEqual([100]);
    expect(amounts(input([invoice], { withoutVat: false, vatPercent: 14 }))).toEqual([114]);
    expect(amounts(input([order('2026-03-01', { lines: [line({ unitCost: 114 })] })], { withoutVat: true, vatPercent: 14 }))).toEqual([100]);
    expect(amounts(input([order('2026-03-01')], { withoutVat: true }))).toEqual([100]);
  });
});
