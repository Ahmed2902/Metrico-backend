import { describe, it, expect } from 'vitest';
import {
  analyzeCommerce,
  type CommerceOrder,
  type CommerceVariant,
} from '../../../src/modules/commerce/commerce.engine.js';
const now = new Date('2026-10-18T12:00:00Z');
function order(
  id: string,
  date = '2026-10-15',
  productId = 'a',
  quantity = 1,
  gross = 100,
  discount = 0,
): CommerceOrder {
  return {
    id,
    date: new Date(`${date}T12:00:00Z`),
    paid: true,
    lines: [
      {
        productId,
        variantId: productId,
        title: `Product ${productId}`,
        quantity,
        gross,
        discount,
        refunds: [],
      },
    ],
  };
}
function variant(id = 'a', overrides: Partial<CommerceVariant> = {}): CommerceVariant {
  return {
    id,
    productId: id,
    title: 'Medium',
    productTitle: `Product ${id}`,
    active: true,
    tracked: true,
    backorders: false,
    availableForSale: true,
    available: 10,
    observedSince: null,
    freshAt: now,
    inStockDays: 0,
    historyDays: 0,
    ...overrides,
  };
}
function run(
  orders: CommerceOrder[],
  variants: CommerceVariant[] = [],
  overrides: Partial<Parameters<typeof analyzeCommerce>[0]> = {},
) {
  return analyzeCommerce({
    now,
    days: 7,
    timezone: 'Africa/Cairo',
    currency: 'EGP',
    orders,
    variants,
    complete: true,
    reason: null,
    historyFrom: '2026-07-20',
    ...overrides,
  });
}
describe('automatic Shopify commerce evidence', () => {
  it('reconciles sales, discounts and multiple partial refunds without double subtraction', () => {
    const o = order('one', '2026-10-15', 'a', 4, 400, 40);
    o.lines[0]!.refunds = [
      { date: new Date('2026-10-16'), units: 1, amount: 90 },
      { date: new Date('2026-10-17'), units: 1, amount: 90 },
    ];
    const result = run([o]);
    expect(result.current).toEqual({
      gross: 400,
      discounts: 40,
      refunds: 180,
      net: 180,
      units: 2,
      orders: 1,
    });
    expect(result.products.reduce((sum, p) => sum + p.current.net, 0)).toBe(result.current.net);
  });
  it('keeps unpaid orders and the partial current day out of paid sales', () => {
    const unpaid = order('unpaid');
    unpaid.paid = false;
    const result = run([unpaid, order('today', '2026-10-18'), order('paid')]);
    expect(result.current.orders).toBe(1);
    expect(result.unpaidOrders).toBe(1);
    expect(result.current.net).toBe(100);
  });
  it('counts unpaid/COD orders as inventory demand while paid sales stay paid-only (INV-11, COM-09)', () => {
    const unpaid = order('unpaid', '2026-10-15', 'a', 3);
    unpaid.paid = false;
    const result = run([unpaid, order('paid', '2026-10-15', 'a', 2)], [variant()]);
    expect(result.current.net).toBe(100); // paid sales unchanged
    expect(result.variants.find((v) => v.id === 'a')?.sold28).toBe(5); // demand includes unpaid
  });
  it('excludes orders marked not demand-eligible (test orders) from demand', () => {
    const test = order('test', '2026-10-15', 'a', 4);
    test.paid = false;
    test.demandEligible = false;
    const result = run([test, order('paid', '2026-10-15', 'a', 2)], [variant()]);
    expect(result.variants.find((v) => v.id === 'a')?.sold28).toBe(2);
  });
  it('uses store-local completed days at a UTC boundary', () => {
    const o = order('cairo-day');
    o.date = new Date('2026-10-17T22:30:00Z');
    expect(run([o]).current.orders).toBe(0);
  });
  it('reconciles quantity and price/mix effects to product and store changes', () => {
    const result = run([
      order('old', '2026-10-07', 'a', 2, 200),
      order('new', '2026-10-15', 'a', 4, 320),
    ]);
    expect(result.products[0]!.quantityEffect + result.products[0]!.priceMixEffect).toBe(120);
    expect(result.products.reduce((sum, p) => sum + p.change, 0)).toBe(result.change);
  });
  it('does not let missing history generate zero-demand or confident findings', () => {
    const result = run(
      Array.from({ length: 20 }, (_, i) => order(String(i), '2026-10-07')),
      [variant()],
      { complete: false, reason: 'Partial sync' },
    );
    expect(result.findings).toEqual([]);
    expect(result.variants[0]!.daysCover).toBeNull();
    expect(result.pairs).toEqual([]);
  });
  it('finds a selling variant gap without requiring merchant trust settings', () => {
    const result = run(
      [order('a', '2026-10-15', 'a', 5, 500)],
      [variant('a', { available: 0 }), variant('b', { productId: 'a', available: 42 })],
    );
    expect(result.findings.find((f) => f.category === 'AVAILABILITY')).toMatchObject({
      evidence: { available: 0, sold28: 5, salesShare: 1 },
    });
  });
  it.each([
    { tracked: false },
    { backorders: true },
    { freshAt: new Date('2026-10-15') },
    { available: null },
    { freshAt: new Date('2026-10-19') },
  ])('withholds runway for unsupported inventory %j', (override) => {
    const result = run([order('a', '2026-10-15', 'a', 28, 2800)], [variant('a', override)]);
    expect(result.variants[0]!.daysCover).toBeNull();
    expect(result.findings.filter((f) => f.category === 'INVENTORY')).toEqual([]);
  });
  it('estimates runway from demand, and zero sales means unavailable rather than zero days', () => {
    expect(
      run([order('a', '2026-10-15', 'a', 28, 2800)], [variant('a', { available: 8 })]).variants[0]!
        .daysCover,
    ).toBe(8);
    expect(run([], [variant()]).variants[0]!.daysCover).toBeNull();
  });
  it('requires genuine inventory observations before calling stock slow', () => {
    expect(run([], [variant()]).variants[0]!.slow).toBe(false);
    expect(
      run([], [variant('a', { historyDays: 28, inStockDays: 28, available: 42 })]).variants[0]!
        .slow,
    ).toBe(true);
  });
  it('compares refund cohorts with the same follow-up and excludes late refunds from the rate', () => {
    const previous = order('old', '2026-08-01', 'a', 40, 4000);
    const recent = order('new', '2026-09-01', 'a', 40, 4000);
    previous.lines[0]!.refunds = [{ date: new Date('2026-08-12'), units: 1, amount: 100 }];
    recent.lines[0]!.refunds = [
      { date: new Date('2026-09-12'), units: 8, amount: 800 },
      { date: new Date('2026-10-15'), units: 10, amount: 1000 },
    ];
    const result = run([previous, recent]);
    expect(result.refundCohorts[0]).toMatchObject({ currentRate: 0.2, previousRate: 0.025 });
    expect(result.findings.some((f) => f.category === 'REFUNDS')).toBe(true);
    expect(run([previous, recent], [], { historyFrom: '2026-08-19' }).refundCohorts).toEqual([]);
  });
  it('detects discount dependency without costs or advertising evidence', () => {
    const recent = Array.from({ length: 20 }, (_, i) =>
      order(`new${i}`, '2026-10-15', 'a', 1, 100, 20),
    );
    const previous = Array.from({ length: 20 }, (_, i) =>
      order(`old${i}`, '2026-10-07', 'a', 1, 100, 5),
    );
    expect(
      run([...recent, ...previous]).findings.find((f) => f.category === 'DISCOUNTS'),
    ).toMatchObject({ evidence: { currentRate: 0.2, previousRate: 0.05 } });
  });
  it('counts distinct basket products and requires support plus lift, not popularity alone', () => {
    const orders = Array.from({ length: 100 }, (_, i) => {
      const o = order(String(i), '2026-10-15', i < 20 ? 'a' : 'c');
      if (i < 20) o.lines.push({ ...order('b', '2026-10-15', 'b').lines[0]!, quantity: 3 });
      return o;
    });
    const result = run(orders, [variant('a'), variant('b'), variant('c')]);
    expect(result.pairs[0]).toMatchObject({
      a: 'a',
      b: 'b',
      orders: 20,
      baskets: 100,
      lift: 5,
      confidence: 1,
    });
    expect(run(orders.slice(0, 99), [variant('a'), variant('b')]).pairs).toEqual([]);
    expect(run(orders, [variant('a'), variant('b', { availableForSale: false })]).pairs).toEqual(
      [],
    );
  });
  it('does not fabricate association for two independently popular products', () => {
    const orders = Array.from({ length: 100 }, (_, i) => {
      const o = order(String(i), '2026-10-15', 'a');
      o.lines.push(order('b', '2026-10-15', 'b').lines[0]!);
      return o;
    });
    expect(run(orders, [variant('a'), variant('b')]).pairs).toEqual([]);
  });
});

it('uses exact selected sales dates, includes partial today, and keeps the previous period separate', () => {
  const snapshot = analyzeCommerce({
    now,
    timezone: 'UTC',
    currency: 'EGP',
    days: 1,
    range: { from: '2026-10-18', to: '2026-10-18' },
    orders: [
      order('today', '2026-10-18', 'a', 1, 120),
      order('previous', '2026-10-17', 'a', 1, 80),
      order('older', '2026-10-16', 'a', 1, 400),
    ],
    variants: [],
    complete: true,
    reason: null,
    historyFrom: '2026-07-01',
  });
  expect(snapshot.window).toEqual({
    from: '2026-10-18',
    to: '2026-10-18',
    previousFrom: '2026-10-17',
    previousTo: '2026-10-17',
  });
  expect(snapshot.current.net).toBe(120);
  expect(snapshot.comparison.net).toBe(80);
});
