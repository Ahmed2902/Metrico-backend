import { describe, expect, it } from 'vitest';

import { changeTone } from '../../../src/modules/analytics-core/index.js';
import { courierCashByDay, type CourierCashRow } from '../../../src/modules/business-performance/money-flow.js';
import { buildCourierMetrics, buildMoneyMetrics, knownTotalCostsOf, missingOfLines, totalCostsOf } from '../../../src/modules/business-performance/money-metrics.js';
import { profitAndLossGaps } from '../../../src/modules/business-performance/profit-and-loss.js';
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

describe('a figure that is only partly known still has its known part', () => {
  const gaps = { unitsWithoutCost: 0, unreadableLines: 0, refundsWithoutProduct: 0 };
  // Two orders on the 4th, one without a product cost; the 5th is whole; on the 6th no cost is known.
  const noCost = { cogsUnit: unknownValue() };
  const orders = [order('2026-03-04'), order('2026-03-04', noCost), order('2026-03-05'), order('2026-03-06', { ...noCost, shippingCost: unknownValue(), paymentFeesEstimated: unknownValue() })];
  const current = period('2026-03-04', '2026-03-06', orders);
  const missing = missingOfLines({
    from: '2026-03-04', to: '2026-03-06', total: current.total, truncated: false, adsBlocked: false, adChannels: null, notConverted: { fixed: 0, oneOff: 0 },
    gaps: profitAndLossGaps(orders.map((money) => ({ money, returnLossUnknown: false, gaps: { ...gaps, unitsWithoutCost: money.cogsUnit.known === 0 ? 1 : 0 } })), 0),
  });
  const metrics = buildMoneyMetrics({ current, previous: { ...current, hasData: true }, missing });

  it('on the day, and only there: a whole day has no second figure, and a day of which nothing is known has none either', () => {
    for (const side of ['current', 'previous'] as const)
      expect(metrics.cogs!.series![side]).toEqual([{ date: '2026-03-04', value: null, knownValue: 300 }, { date: '2026-03-05', value: 300 }, { date: '2026-03-06', value: null }]);
    expect(metrics.netRevenue!.series!.current.every((p) => !('knownValue' in p))).toBe(true);
  });

  it('for the figures made of other lines too, and their exact value stays null', () => {
    // 4 March: costs 300 + 100 + 40 of two orders. 5 March: 370. 6 March: nothing.
    expect(metrics.totalCosts).toMatchObject({ value: null, knownValue: 810, state: 'UNKNOWN' });
    expect(metrics.totalCosts!.series!.current).toEqual([{ date: '2026-03-04', value: null, knownValue: 440 }, { date: '2026-03-05', value: 370 }, { date: '2026-03-06', value: null }]);
    expect(metrics.costPerOrder).toMatchObject({ value: null, knownValue: 202.5 });
    expect(metrics.cogsPerOrder!.series!.current[0]).toEqual({ date: '2026-03-04', value: null, knownValue: 150 });
    expect(metrics.totalCostsShareOfSales!.knownValue).toBeCloseTo((810 / 3600) * 100, 6);
    expect(metrics.profitPerOrder!.value).toBeNull();
    expect(metrics.profitPerOrder!.knownValue).toBeCloseTo(current.total.netProfit.knownAmount / 4, 6);
  });

  it('a period without orders has nothing to divide by', () => {
    const empty = buildMoneyMetrics({ current: period('2026-03-04', '2026-03-04', []), previous: null });
    expect(empty.costPerOrder).toMatchObject({ value: null, knownValue: null });
  });

  it('the total costs of a bucket: the known part only when the whole is not known', () => {
    expect(current.days.map((d) => [totalCostsOf(d.statement), knownTotalCostsOf(d.statement)])).toEqual([[null, 440], [370, null], [null, null]]);
  });

  it('says what it lacks in the codes of the profit and loss page, and nothing when it is whole', () => {
    const cost = { code: 'PRODUCT_COST', count: 2, fixPath: '/app/finance?tab=costs' };
    const fee = { code: 'PAYMENT_FEE', count: 1, fixPath: '/app/finance?tab=costs' };
    const shipping = { code: 'SHIPPING_COST', count: 1, fixPath: '/app/settings?tab=shipping' };
    expect(metrics.cogs!.missing).toEqual([cost]);
    expect(metrics.totalCosts!.missing).toEqual([cost, shipping, fee]);
    expect(metrics.netProfit!.missing).toEqual([cost, shipping, fee]);
    expect(metrics.netRevenue).not.toHaveProperty('missing');
    expect(metrics.adSpend).not.toHaveProperty('missing');
  });

  it('names a stopped ad channel and an expense in another currency', () => {
    const total = buildMoneyStatement({
      from: '2026-03-04', to: '2026-03-04', groupBy: 'day', orders: [], noAdChannels: false, connectedChannels: ['META'],
      days: [{ date: '2026-03-04', adSpend: [{ provider: 'META', amount: 20, unavailable: 1 }], fixed: 0, oneOff: 0, returnLoss: 0, returnLossPending: 0, returnLossUnknown: 0, fixedUnavailable: 1, oneOffUnavailable: 0 }],
    }).total;
    const lacks = missingOfLines({
      from: '2026-03-04', to: '2026-03-04', total, truncated: false, adsBlocked: false, notConverted: { fixed: 1, oneOff: 0 }, gaps: profitAndLossGaps([], 0),
      adChannels: [{ provider: 'META', state: 'STOPPED', knownThrough: '2026-03-01' }],
    });
    const ads = { code: 'ADS_STOPPED', count: null, fixPath: '/app/integrations#meta-integration' };
    const rate = { code: 'EXCHANGE_RATE', count: 1, fixPath: '/app/finance?tab=entries&month=2026-03' };
    expect([lacks.get('adSpend'), lacks.get('fixedCosts'), lacks.get('oneOffExpenses'), lacks.get('netProfit')]).toEqual([[ads], [rate], [], [ads, rate]]);
  });

  it('gives shipping charged its share of net sales, and net sales the whole', () => {
    expect(metrics.shippingCharged!.share).toBeCloseTo((200 / 3600) * 100, 6);
    expect(metrics.netRevenue!.share).toBe(100);
  });
});

describe('Courier figures by the day the courier closed the parcel', () => {
  const parcel = (at: string, over: Partial<CourierCashRow> = {}): CourierCashRow => ({ status: 'DELIVERED', codAmount: 500, shippingFee: 60, codFee: 5, currencyCode: 'EGP', at: new Date(at), ...over });
  const dayOf = (at: Date) => at.toISOString().slice(0, 10);
  const rows = [
    parcel('2026-03-04T10:00:00Z'), parcel('2026-03-04T11:00:00Z', { status: 'RETURNED', codAmount: 0 }), parcel('2026-03-04T12:00:00Z', { currencyCode: 'USD' }),
    parcel('2026-03-06T10:00:00Z'), parcel('2026-03-06T11:00:00Z', { codAmount: null }),
    parcel('2026-03-07T11:00:00Z', { codAmount: null, shippingFee: null, codFee: null }),
  ];
  const flow = { codCollected: 1000, fees: 260, delivered: 4, returned: 1, withoutAmount: 2 };
  const side = (dates: string[], of: CourierCashRow[], readFrom: string | null) => ({ dates, byDay: courierCashByDay(of, 'EGP', dayOf), readFrom });
  const metrics = buildCourierMetrics(flow, { codCollected: 500, fees: 65, delivered: 1, returned: 0 }, {
    current: side(['2026-03-04', '2026-03-05', '2026-03-06', '2026-03-07'], rows, '2026-03-02'),
    previous: side(['2026-02-28', '2026-03-01', '2026-03-02', '2026-03-03'], [parcel('2026-03-02T10:00:00Z')], '2026-03-02'),
  });

  it('a day without closed parcels brought 0, one with a parcel without an amount is partly known, one before the courier is not known', () => {
    expect(metrics.codCollected!.series!.current).toEqual([
      { date: '2026-03-04', value: 500 }, { date: '2026-03-05', value: 0 }, { date: '2026-03-06', value: null, knownValue: 500 }, { date: '2026-03-07', value: null },
    ]);
    expect(metrics.codCollected!.series!.previous.map((p) => p.value)).toEqual([null, null, 500, 0]);
    expect(metrics.courierFees!.series!.current.map((p) => p.value)).toEqual([130, 0, 130, null]);
  });

  it('the delivered share of a day without closed parcels is no share, not 0', () => {
    expect(metrics.deliveredShare!.series!.current.map((p) => p.value)).toEqual([50, null, 100, 100]);
  });

  it('says how many parcels have no amount, and leaves the totals as they are', () => {
    expect(metrics.codCollected).toMatchObject({ value: 1000, missing: [{ code: 'COURIER_AMOUNT', count: 2, fixPath: null }] });
    expect(metrics.courierFees).toMatchObject({ value: 260, missing: [{ code: 'COURIER_AMOUNT', count: 1, fixPath: null }] });
    expect(metrics.deliveredShare).not.toHaveProperty('missing');
  });
});
