import { describe, expect, it } from 'vitest';

import { changeTone } from '../../../src/modules/analytics-core/index.js';
import { buildMoneyMetrics } from '../../../src/modules/business-performance/money-metrics.js';
import { buildMoneyStatement, knownValue, measure, unknownValue, type OrderMoney } from '../../../src/modules/business-performance/money-statement.js';

const order = (date: string, over: Partial<OrderMoney> = {}): OrderMoney => ({
  date,
  grossSales: knownValue(1000),
  discounts: knownValue(100),
  refunds: knownValue(0),
  shippingCharged: knownValue(50),
  shippingCost: knownValue(50),
  shippingSource: 'SHOPIFY_SHIPPING_CHARGE',
  cogsUnit: knownValue(300),
  cogsCustom: measure(),
  paymentFeesActual: measure(),
  paymentFeesEstimated: knownValue(20),
  otherCosts: {},
  otherCostsUnknown: 0,
  otherCostsTotal: 0,
  ...over,
});
const period = (from: string, to: string, orders: OrderMoney[], days: never[] = []) => {
  const built = buildMoneyStatement({ from, to, groupBy: 'day', orders, days, noAdChannels: true });
  return { total: built.total, days: built.buckets.map((b) => ({ from: b.from, statement: b.statement })), hasData: orders.length > 0 };
};

describe('Money metrics (AHM-315)', () => {
  it('gives every line its previous period, change, daily series and share of net revenue', () => {
    const current = period('2026-03-04', '2026-03-05', [order('2026-03-04'), order('2026-03-04'), order('2026-03-05')]);
    const previous = period('2026-03-02', '2026-03-03', [order('2026-03-02')]);
    const metrics = buildMoneyMetrics({ current, previous, revenueState: 'ASSUMED' });

    const net = metrics.netRevenue!;
    expect(net.value).toBe(2700);
    expect(net.previous).toBe(900);
    expect(net.change).toEqual({ absolute: 1800, percent: 200 });
    expect(net.state).toBe('ASSUMED');
    expect(net.series!.current).toEqual([
      { date: '2026-03-04', value: 1800 },
      { date: '2026-03-05', value: 900 },
    ]);
    expect(net.series!.previous).toEqual([
      { date: '2026-03-02', value: 900 },
      { date: '2026-03-03', value: 0 },
    ]);
    expect(metrics.cogs!.share).toBeCloseTo((900 / 2700) * 100, 4);
    expect(metrics.cogs!.state).toBe('MEASURED');
  });

  it('colours a cost line by goodWhen down and a revenue line by goodWhen up', () => {
    const current = period('2026-03-04', '2026-03-04', [order('2026-03-04'), order('2026-03-04')]);
    const previous = period('2026-03-02', '2026-03-02', [order('2026-03-02')]);
    const metrics = buildMoneyMetrics({ current, previous });
    expect(metrics.netRevenue!.goodWhen).toBe('up');
    expect(changeTone(metrics.netRevenue!)).toBe('good');
    expect(metrics.cogs!.goodWhen).toBe('down');
    expect(changeTone(metrics.cogs!)).toBe('bad');
  });

  it('has no previous values when the comparison was not asked for', () => {
    const current = period('2026-03-04', '2026-03-04', [order('2026-03-04')]);
    const metrics = buildMoneyMetrics({ current, previous: null });
    expect(metrics.netRevenue!.previous).toBeNull();
    expect(metrics.netRevenue!.change).toBeNull();
    expect(metrics.netRevenue!.series!.previous).toEqual([{ date: '2026-03-04', value: null }]);
  });

  it('keeps an unknown cost Unknown, with the known part, and never turns it into 0', () => {
    const current = period('2026-03-04', '2026-03-04', [order('2026-03-04', { cogsUnit: unknownValue() })]);
    const metrics = buildMoneyMetrics({ current, previous: null });
    expect(metrics.cogs!.value).toBeNull();
    expect(metrics.cogs!.state).toBe('UNKNOWN');
    expect(metrics.cogs!.change).toBeNull();
    expect(metrics.netProfit!.value).toBeNull();
  });

  it('a previous period with no orders gives null, not 0, and no change', () => {
    const current = period('2026-03-04', '2026-03-04', [order('2026-03-04')]);
    const previous = period('2026-03-02', '2026-03-02', []);
    const metrics = buildMoneyMetrics({ current, previous });
    expect(metrics.netRevenue!.previous).toBeNull();
    expect(metrics.netRevenue!.change).toBeNull();
    expect(metrics.netRevenue!.series!.previous).toEqual([{ date: '2026-03-02', value: null }]);
  });

  it('a previous period with orders but one empty day keeps that day as a real 0', () => {
    const current = period('2026-03-04', '2026-03-05', [order('2026-03-04')]);
    const previous = period('2026-03-02', '2026-03-03', [order('2026-03-02')]);
    const metrics = buildMoneyMetrics({ current, previous });
    expect(metrics.netRevenue!.series!.previous).toEqual([
      { date: '2026-03-02', value: 900 },
      { date: '2026-03-03', value: 0 },
    ]);
  });
});
