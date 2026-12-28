import { describe, expect, it } from 'vitest';
import { orderValueOf, sumOrderSales, type OrderSalesRow } from '../../../../src/modules/analytics-core/metrics/order-sales.js';

const row = (patch: Partial<OrderSalesRow>): OrderSalesRow => ({ period: 'CURRENT', segment: 'NEW', day: '2026-12-01', orders: 1, sales: 0, unreadSales: 0, net: 0, unreadNet: 0, ...patch });

describe('what the placed orders sold', () => {
  it('takes the average before returns and the net after them, as Shopify does', () => {
    expect(sumOrderSales([row({ orders: 2, sales: 300, net: 200 }), row({ day: '2026-12-02', orders: 1, sales: 150, net: 150 })])).toEqual({ sales: 450, netSales: 350, knownNetSales: 350, aov: 150 });
  });
  it('a return that cannot be read leaves the average known and the net unknown', () => {
    expect(sumOrderSales([row({ orders: 2, sales: 300, net: 100, unreadNet: 1 })])).toEqual({ sales: 300, netSales: null, knownNetSales: 100, aov: 150 });
  });
  it('an order that cannot be read is never a 0', () => {
    expect(sumOrderSales([row({ orders: 2, sales: 100, unreadSales: 1, net: 100, unreadNet: 1 })])).toMatchObject({ sales: null, netSales: null, aov: null });
  });
  it('no orders: nothing sold and no average', () => {
    expect(sumOrderSales([])).toEqual({ sales: 0, netSales: 0, knownNetSales: 0, aov: null });
  });
  it('gives one period and one kind of customer', () => {
    const rows = [row({ sales: 100 }), row({ segment: 'RETURNING', sales: 60 }), row({ period: 'COMPARISON', sales: 40 })];
    expect([orderValueOf(rows, 'CURRENT'), orderValueOf(rows, 'CURRENT', 'NEW'), orderValueOf(rows, 'CURRENT', 'RETURNING'), orderValueOf(rows, 'COMPARISON')]).toEqual([80, 100, 60, 40]);
  });
});
