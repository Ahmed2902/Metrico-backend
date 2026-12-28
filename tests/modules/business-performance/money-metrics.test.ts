import { describe, expect, it } from 'vitest';

import { changeTone } from '../../../src/modules/analytics-core/index.js';
import { buildCourierMetrics, buildMoneyMetrics, totalCostsOf } from '../../../src/modules/business-performance/money-metrics.js';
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

describe('Home hero metrics from Money (AHM-316)', () => {
  it('gives profit per order with its previous period, and null with no orders', () => {
    const current = period('2026-03-04', '2026-03-05', [order('2026-03-04'), order('2026-03-05')]);
    const previous = period('2026-03-02', '2026-03-03', []);
    const m = buildMoneyMetrics({ current, previous });
    expect(m.profitPerOrder!.value).toBe(current.total.netProfit.amount! / 2);
    expect(m.profitPerOrder!.previous).toBeNull();
    expect(m.profitPerOrder!.change).toBeNull();
  });

  it('is Unknown for ROAS on delivered orders unless revenue is counted on delivery and ads were spent', () => {
    const current = period('2026-03-04', '2026-03-05', [order('2026-03-04')]);
    current.total.adSpend.amount = 200;
    const placed = buildMoneyMetrics({ current, previous: null, deliveredBasis: false });
    expect(placed.roasOnDelivered).toMatchObject({ value: null, state: 'UNKNOWN' });
    const delivered = buildMoneyMetrics({ current, previous: null, deliveredBasis: true, revenueState: 'ASSUMED' });
    expect(delivered.roasOnDelivered!.value).toBe(current.total.revenue.netRevenue.amount! / 200);
    expect(delivered.roasOnDelivered!.state).toBe('ASSUMED');
    current.total.adSpend.amount = 0;
    expect(buildMoneyMetrics({ current, previous: null, deliveredBasis: true }).roasOnDelivered!.value).toBeNull();
  });
});

describe('Courier cash metrics (AHM-316)', () => {
  const flow = (over: Partial<{ codCollected: number; fees: number; delivered: number; returned: number; withoutAmount: number }> = {}) => ({
    codCollected: 8000,
    fees: 900,
    delivered: 8,
    returned: 2,
    withoutAmount: 1,
    ...over,
  });

  it('gives COD collected, delivered share and courier fees with change and goodWhen', () => {
    const m = buildCourierMetrics(flow(), flow({ codCollected: 4000, fees: 600, delivered: 5, returned: 5 }));
    expect(m.codCollected).toMatchObject({ value: 8000, previous: 4000, state: 'COURIER_CONFIRMED', goodWhen: 'up' });
    expect(m.codCollected!.coverage).toEqual({ known: 9, total: 10 });
    expect(m.deliveredShare).toMatchObject({ value: 80, previous: 50 });
    expect(m.courierFees).toMatchObject({ value: 900, previous: 600, goodWhen: 'down' });
    expect(changeTone(m.courierFees!)).toBe('bad');
  });

  it('is Unknown with no closed shipments and has no previous for an empty period, never 0', () => {
    const none = buildCourierMetrics(flow({ delivered: 0, returned: 0, codCollected: 0, fees: 0 }), flow({ delivered: 0, returned: 0 }));
    expect(none.codCollected).toMatchObject({ value: null, state: 'UNKNOWN', previous: null });
    expect(none.deliveredShare!.value).toBeNull();
    const noPrevious = buildCourierMetrics(flow(), flow({ delivered: 0, returned: 0 }));
    expect(noPrevious.codCollected!.previous).toBeNull();
    expect(noPrevious.deliveredShare!.change).toBeNull();
  });
});

describe('Net profit breakdown lines (AHM-316)', () => {
  it('has every line of the derived formula, so the parts add up to net profit', () => {
    const current = period('2026-03-04', '2026-03-05', [order('2026-03-04'), order('2026-03-05')]);
    const m = buildMoneyMetrics({ current, previous: null });
    const v = (key: string) => m[key]!.value!;
    // netProfit = netRevenue + shippingCharged - cogs - shippingCost - paymentFees - returnLoss - otherCosts - adSpend - fixedCosts - oneOffExpenses
    const sum =
      v('netRevenue') + v('shippingCharged') - v('cogs') - v('shippingCost') - v('paymentFees') - v('returnLoss') -
      v('otherCosts') - v('adSpend') - v('fixedCosts') - v('oneOffExpenses');
    expect(sum).toBeCloseTo(v('netProfit'), 6);
    expect(m.discounts!.goodWhen).toBe('down');
  });
  it('totals the cost parts, apart from returned-parcel loss, and gives each per order', () => {
    const current = period('2026-03-04', '2026-03-04', [order('2026-03-04'), order('2026-03-04')]);
    const previous = period('2026-03-02', '2026-03-02', [order('2026-03-02')]);
    const m = buildMoneyMetrics({ current, previous });
    const parts = ['cogs', 'shippingCost', 'paymentFees', 'otherCosts', 'adSpend', 'fixedCosts', 'oneOffExpenses'].map((k) => m[k]!.value ?? 0);
    expect(m.totalCosts!.value).toBeCloseTo(parts.reduce((a, b) => a + b, 0), 6);
    expect(m.totalCosts!.goodWhen).toBe('down');
    expect(m.totalCostsShareOfSales!.value).toBeCloseTo(((m.totalCosts!.value ?? 0) / (m.netRevenue!.value ?? 1)) * 100, 6);
    expect(m.costPerOrder!.value).toBeCloseTo((m.totalCosts!.value ?? 0) / 2, 6);
    expect(m.cogsPerOrder!.value).toBe(m.cogs!.value! / 2);
    expect(m.shippingPerOrder!.value).toBe(m.shippingCost!.value! / 2);
    expect(m.costPerOrder!.previous).toBeCloseTo((m.totalCosts!.previous ?? 0) / 1, 6);
    // Every part is there, so what an order costs can be read as a list that adds up.
    const perOrder = ['cogs', 'adSpend', 'shipping', 'paymentFees', 'otherCosts', 'fixedCosts', 'oneOffExpenses'].map((k) => m[`${k}PerOrder`]!.value ?? 0);
    expect(perOrder.reduce((a, b) => a + b, 0)).toBeCloseTo(m.costPerOrder!.value!, 6);
    expect(m).not.toHaveProperty('adVatPerOrder');
  });

  it('is Unknown, not a smaller total, when one cost part is Unknown, and has no per-order figure with no orders', () => {
    const unknown = period('2026-03-04', '2026-03-04', [order('2026-03-04', { cogsUnit: unknownValue() })]);
    const m = buildMoneyMetrics({ current: unknown, previous: null });
    expect(m.cogs!.value).toBeNull();
    expect(m.totalCosts!.value).toBeNull();
    expect(m.costPerOrder!.value).toBeNull();
    const none = period('2026-03-04', '2026-03-04', []);
    expect(buildMoneyMetrics({ current: none, previous: null }).costPerOrder!.value).toBeNull();
  });

  it('gives each period a total that adds up to the headline, and none for a period with an Unknown part', () => {
    const p = period('2026-03-04', '2026-03-05', [order('2026-03-04'), order('2026-03-05'), order('2026-03-05')]);
    const totals = p.days.map((d) => totalCostsOf(d.statement));
    expect(totals).toEqual([370, 740]);
    expect(buildMoneyMetrics({ current: p, previous: null }).totalCosts!.value).toBe(1110);

    const mixed = period('2026-03-04', '2026-03-05', [order('2026-03-04', { cogsUnit: unknownValue() }), order('2026-03-05')]);
    expect(mixed.days.map((d) => totalCostsOf(d.statement))).toEqual([null, 370]);
  });
});
