import { describe, expect, it } from 'vitest';

import { buildMoneyStatement, knownValue, measure, unknownValue, type OrderMoney } from '../../../src/modules/business-performance/money-statement.js';
import { applyDeliveredBasis, BASIS_UNAVAILABLE, REVENUE_BASES, type BasisOrder } from '../../../src/modules/business-performance/revenue-basis.js';

const money = (date: string, over: Partial<OrderMoney> = {}): OrderMoney => ({
  date,
  grossSales: knownValue(1000),
  discounts: knownValue(100),
  refunds: knownValue(0),
  shippingCharged: knownValue(50),
  shippingCost: knownValue(40),
  shippingSource: 'COURIER',
  cogsUnit: knownValue(300),
  cogsCustom: measure(),
  paymentFeesActual: knownValue(20),
  paymentFeesEstimated: measure(),
  otherCosts: {},
  otherCostsUnknown: 0,
  otherCostsTotal: 0,
  ...over,
});
const order = (id: string, date: string, over: Partial<BasisOrder> = {}): BasisOrder => ({
  orderId: id,
  orderDate: date,
  money: money(date),
  fulfilled: true,
  shipment: { verified: 'DELIVERED', eventDate: date },
  noShipmentExpected: false,
  ...over,
});
const RANGE = { from: '2026-12-01', to: '2026-12-07' };
const statement = (orders: OrderMoney[], range = RANGE) => buildMoneyStatement({ from: range.from, to: range.to, groupBy: 'month', orders, days: [], noAdChannels: true }).total;

describe('applyDeliveredBasis', () => {
  it('gives the same totals as order-placed when every order is delivered the day it was placed', () => {
    const orders = [order('a', '2026-12-02'), order('b', '2026-12-03'), order('c', '2026-12-05')];
    const placed = statement(orders.map((o) => o.money));
    const delivered = statement(applyDeliveredBasis(orders, RANGE).orders.map((o) => o.money));
    expect(delivered.revenue.netRevenue.amount).toBe(placed.revenue.netRevenue.amount);
    expect(delivered.netProfit.amount).toBe(placed.netProfit.amount);
    expect(delivered.orders).toBe(placed.orders);
  });

  it('moves an order delivered in the next window to that window', () => {
    const late = order('a', '2026-12-06', { shipment: { verified: 'DELIVERED', eventDate: '2026-12-09' } });
    const thisWindow = applyDeliveredBasis([late], RANGE);
    expect(statement(thisWindow.orders.map((o) => o.money)).orders).toBe(0);
    const next = { from: '2026-12-08', to: '2026-12-14' };
    const nextWindow = applyDeliveredBasis([late], next);
    expect(statement(nextWindow.orders.map((o) => o.money), next).orders).toBe(1);
    expect(nextWindow.orders[0]!.money.date).toBe('2026-12-09');
  });

  it('an order placed before the range and delivered in it counts in the range', () => {
    const r = applyDeliveredBasis([order('a', '2026-11-28', { shipment: { verified: 'DELIVERED', eventDate: '2026-12-03' } })], RANGE);
    expect(statement(r.orders.map((o) => o.money)).revenue.grossSales.amount).toBe(1000);
    expect(r.counted.courierConfirmed).toBe(1);
  });

  it('lines add up exactly: net profit is the sum of its parts on the delivered basis', () => {
    const r = applyDeliveredBasis([order('a', '2026-12-02'), order('b', '2026-12-03', { shipment: { verified: 'RETURNED', eventDate: '2026-12-06' } })], RANGE);
    const s = statement(r.orders.map((o) => o.money));
    const n = (l: { knownAmount: number }) => l.knownAmount;
    const expected = n(s.revenue.netRevenue) + n(s.revenue.shippingCharged) - n(s.costs.cogs) - n(s.costs.shippingCost) - n(s.costs.paymentFees) - n(s.costs.returnLoss) - n(s.costs.otherCosts);
    expect(Math.round(n(s.netProfit) * 100)).toBe(Math.round(expected * 100));
  });

  it('an order not delivered yet is pending, not revenue, and is never counted as zero revenue', () => {
    const r = applyDeliveredBasis([order('a', '2026-12-02'), order('b', '2026-12-03', { shipment: { verified: null, eventDate: null } })], RANGE);
    expect(r.orders).toHaveLength(1);
    expect(r.pending).toEqual({ orders: 1, netRevenue: 900, unknownOrders: 0 });
  });

  it('a pending order whose value is Unknown is counted as unknown, not 0', () => {
    const unknownRev = money('2026-12-03', { grossSales: unknownValue() });
    const r = applyDeliveredBasis([order('b', '2026-12-03', { money: unknownRev, shipment: { verified: null, eventDate: null } })], RANGE);
    expect(r.pending).toEqual({ orders: 1, netRevenue: 0, unknownOrders: 1 });
  });

  it('pending orders placed before the range are not listed', () => {
    const r = applyDeliveredBasis([order('a', '2026-11-20', { shipment: { verified: null, eventDate: null } })], RANGE);
    expect(r.pending.orders).toBe(0);
  });

  it('a parcel that came back earns no revenue and no product cost but keeps its shipping and fees', () => {
    const r = applyDeliveredBasis([order('a', '2026-12-02', { shipment: { verified: 'FAILED', eventDate: '2026-12-05' } })], RANGE);
    const s = statement(r.orders.map((o) => o.money));
    expect(s.revenue.grossSales.amount).toBe(0);
    expect(s.costs.cogs.amount).toBe(0);
    expect(s.costs.shippingCost.amount).toBe(40);
    expect(s.costs.paymentFees.amount).toBe(20);
    expect(r.counted.notDelivered).toBe(1);
  });

  it('without a courier, fulfilled orders are Assumed delivered on their order day and unfulfilled ones are pending', () => {
    const noCourier = (id: string, fulfilled: boolean) => order(id, '2026-12-02', { shipment: null, noShipmentExpected: true, fulfilled });
    const r = applyDeliveredBasis([noCourier('a', true), noCourier('b', false)], RANGE);
    expect(r.orders.map((o) => o.orderId)).toEqual(['a']);
    expect(r.counted.assumed).toBe(1);
    expect(r.pending.orders).toBe(1);
  });

  it('with a courier connected, an order placed after it with no shipment yet is pending even if fulfilled', () => {
    const r = applyDeliveredBasis([order('a', '2026-12-02', { shipment: null, noShipmentExpected: false, fulfilled: true })], RANGE);
    expect(r.orders).toHaveLength(0);
    expect(r.pending.orders).toBe(1);
  });

  it('a delivery confirmed without a date is counted on the order day and reported', () => {
    const r = applyDeliveredBasis([order('a', '2026-12-02', { shipment: { verified: 'DELIVERED', eventDate: null } })], RANGE);
    expect(r.orders[0]!.money.date).toBe('2026-12-02');
    expect(r.counted.withoutDeliveryDate).toBe(1);
  });
});

describe('no assumed payout delay (2026-12-12)', () => {
  it('offers only Ordered and Delivered, and a delivered order counts on its delivery day', () => {
    expect([...REVENUE_BASES]).toEqual(['ORDER_PLACED', 'DELIVERED']);
    expect(Object.keys(BASIS_UNAVAILABLE)).toEqual([]);
    const o = order('a', '2026-12-02', { shipment: { verified: 'DELIVERED', eventDate: '2026-12-05' } });
    expect(applyDeliveredBasis([o], RANGE).orders[0]!.money.date).toBe('2026-12-05');
  });
});

describe('with a courier (docs/COURIER_PROFIT.md)', () => {
  const none = { shipment: null, noShipmentExpected: false };
  it('an order from before the courier stays Assumed, fulfilled or not, until there is a final outcome', () => {
    const before = { ...none, assumedBefore: true, noShipmentExpected: true };
    const out = applyDeliveredBasis([
      order('kept', '2026-12-02', { ...before, fulfilled: false }),
      order('moving', '2026-12-02', { ...before, shipment: { verified: null, eventDate: null } }),
      order('refused', '2026-12-02', { ...before, shipment: { verified: 'FAILED', eventDate: '2026-12-03' } }),
    ], RANGE);
    expect(out.orders.map((o) => [o.orderId, o.delivery])).toEqual([['kept', 'ASSUMED'], ['moving', 'ASSUMED'], ['refused', 'NOT_DELIVERED']]);
  });
  it('a new order without a parcel is pending, also when Shopify says fulfilled', () => {
    expect(applyDeliveredBasis([order('a', '2026-12-02', none)], RANGE)).toMatchObject({ orders: [], pending: { orders: 1, netRevenue: 900 } });
  });
  it('a cancelled order counts only when its parcel came back, and never waits', () => {
    const verified = (v: 'DELIVERED' | 'RETURNED' | 'FAILED' | 'CANCELLED' | null) => order(String(v), '2026-12-02', { cancelled: true, shipment: { verified: v, eventDate: '2026-12-03' } });
    const out = applyDeliveredBasis([verified('DELIVERED'), verified('RETURNED'), verified('FAILED'), verified('CANCELLED'), verified(null)], RANGE);
    expect(out.orders.map((o) => o.orderId)).toEqual(['RETURNED', 'FAILED']);
    expect(out.pending.orders).toBe(0);
  });
  it('a refused order is a cost and not a sale', () => {
    const total = statement(applyDeliveredBasis([order('a', '2026-12-02', { shipment: { verified: 'FAILED', eventDate: '2026-12-03' } })], RANGE).orders.map((o) => o.money));
    expect(total.orders).toBe(0);
    expect(total.netProfit.amount).toBe(-60);
  });
});
