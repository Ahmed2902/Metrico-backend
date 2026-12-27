import { describe, expect, it, vi } from 'vitest';

import { comparisonRange } from '../../../src/lib/store-dates.js';
import { buildCostPerDeliveredOrder, costChange, type CostOrder } from '../../../src/modules/business-performance/cost-per-delivered-order.js';
import { CostPerDeliveredOrderService } from '../../../src/modules/business-performance/cost-per-delivered-order.service.js';
import { orderMoney } from '../../../src/modules/business-performance/money-inputs.js';
import { resolveOrderPaymentFees } from '../../../src/modules/costs/index.js';
import { buildMoneyStatement, knownValue, measure, unknownValue, type OrderMoney } from '../../../src/modules/business-performance/money-statement.js';

const order = (id: string, over: Partial<CostOrder> = {}): CostOrder => ({
  orderId: id,
  regionKey: 'EG-C',
  regionName: 'Cairo',
  products: [{ productId: 'p1', title: 'Shirt' }],
  delivered: true,
  shipping: knownValue(50),
  codFee: knownValue(10),
  packaging: knownValue(5),
  returnLoss: { amount: 0, unknown: false },
  ...over,
});

describe('buildCostPerDeliveredOrder', () => {
  it('divides every cost, including the parcels that came back, by the delivered orders', () => {
    const { total } = buildCostPerDeliveredOrder([
      order('a'),
      order('b'),
      order('c', { delivered: false, returnLoss: { amount: 30, unknown: false } }),
    ]);
    expect(total.orders).toBe(3);
    expect(total.deliveredOrders).toBe(2);
    expect(total.components.shipping.knownAmount).toBe(150);
    expect(total.components.codFee.knownAmount).toBe(30);
    expect(total.components.packaging.knownAmount).toBe(15);
    expect(total.components.returnLoss.knownAmount).toBe(30);
    expect(total.knownTotal).toBe(225);
    expect(total.value).toBe(112.5);
    expect(total.state).toBe('KNOWN');
  });

  it('components add up to the total', () => {
    const { total } = buildCostPerDeliveredOrder([order('a'), order('b', { returnLoss: { amount: 12.34, unknown: false } }), order('c', { delivered: false })]);
    const parts = Object.values(total.components).reduce((s, c) => s + c.knownAmount, 0);
    expect(Math.round(parts * 100) / 100).toBe(total.knownTotal);
  });

  it('a component with an unknown part makes the total Partial, never 0 and never a made-up figure', () => {
    const { total } = buildCostPerDeliveredOrder([order('a'), order('b', { shipping: unknownValue() })]);
    expect(total.state).toBe('PARTIAL');
    expect(total.value).toBeNull();
    expect(total.missing).toEqual(['shipping']);
    expect(total.components.shipping.state).toBe('PARTIAL');
    expect(total.components.shipping.unknownOrders).toBe(1);
    expect(total.components.shipping.perDeliveredOrder).toBeNull();
    // What is known is still shown.
    expect(total.components.shipping.knownAmount).toBe(50);
    expect(total.knownValue).toBe((50 + 20 + 10) / 2);
    expect(total.components.codFee.perDeliveredOrder).toBe(10);
  });

  it('an unknown return loss is Partial too', () => {
    const { total } = buildCostPerDeliveredOrder([order('a', { returnLoss: { amount: 0, unknown: true } })]);
    expect(total.state).toBe('PARTIAL');
    expect(total.missing).toEqual(['returnLoss']);
    expect(total.value).toBeNull();
  });

  it('with no delivered orders there is no figure, not 0', () => {
    const { total } = buildCostPerDeliveredOrder([order('a', { delivered: false })]);
    expect(total.state).toBe('NO_DELIVERED_ORDERS');
    expect(total.value).toBeNull();
    expect(total.knownValue).toBeNull();
    expect(buildCostPerDeliveredOrder([]).total.state).toBe('NO_DELIVERED_ORDERS');
  });

  it('splits by region and by product, sharing an order between its products', () => {
    const { byRegion, byProduct } = buildCostPerDeliveredOrder([
      order('a'),
      order('b', { regionKey: 'EG-ALX', regionName: 'Alexandria', products: [{ productId: 'p1', title: 'Shirt' }, { productId: 'p2', title: 'Hat' }] }),
    ]);
    expect(byRegion.map((g) => [g.label, g.deliveredOrders])).toEqual([['Alexandria', 1], ['Cairo', 1]]);
    const shirt = byProduct.find((g) => g.key === 'p1')!;
    const hat = byProduct.find((g) => g.key === 'p2')!;
    // Order b is shared half and half; order a is all shirt.
    expect(shirt.components.shipping.knownAmount).toBe(75);
    expect(hat.components.shipping.knownAmount).toBe(25);
    expect(shirt.lowSample).toBe(true);
  });

  it('keeps an order with no region in its own group', () => {
    const { byRegion } = buildCostPerDeliveredOrder([order('a', { regionKey: null, regionName: null })]);
    expect(byRegion[0]).toMatchObject({ key: 'UNKNOWN', label: 'Unknown region' });
  });
});

describe('costChange', () => {
  const total = (...orders: CostOrder[]) => buildCostPerDeliveredOrder(orders).total;
  it('compares the per-order values', () => {
    const now = total(order('a', { shipping: knownValue(80) }));
    const before = total(order('b', { shipping: knownValue(50) }));
    expect(costChange(now, before)).toEqual({ absolute: 30, percent: 46.2 });
  });
  it('has no change when either side has no value', () => {
    expect(costChange(total(order('a')), total(order('b', { delivered: false })))).toBeNull();
    expect(costChange(total(order('a', { shipping: unknownValue() })), total(order('b')))).toBeNull();
  });
});

describe('courier COD fee in the Money inputs (regression)', () => {
  const base = { date: '2026-03-01', lines: [], unallocatedRefunds: 0, costs: { currency: 'EGP', lines: [], orderItems: [], totals: {} } as never, shipping: null };
  const fee = (gatewayKey: string, source: 'COURIER' | 'GATEWAY' | 'ESTIMATED' | 'UNKNOWN', amount: number | null) => ({ gatewayKey, gatewayName: gatewayKey, source, amount, currencyCode: 'EGP', reason: null, basis: {}, fallbackFromActual: false });

  it('counts a fee the courier reported as an actual fee, not Unknown', () => {
    const m = orderMoney({ ...base, fees: { lines: [fee('cash_on_delivery_cod', 'COURIER', 12)] } as never });
    expect(m.paymentFeesActual).toEqual({ amount: 12, known: 1, total: 1 });
    expect(m.paymentFeesEstimated.total).toBe(0);
    expect(m.codFee).toEqual({ amount: 12, known: 1, total: 1 });
  });

  it('separates the COD fee from card fees, and keeps an unknown COD fee unknown', () => {
    const m = orderMoney({ ...base, fees: { lines: [fee('cash_on_delivery_cod', 'UNKNOWN', null), fee('shopify_payments', 'ESTIMATED', 30)] } as never });
    expect(m.codFee).toEqual({ amount: 0, known: 0, total: 1 });
    expect(m.paymentFeesEstimated).toEqual({ amount: 30, known: 1, total: 2 });
  });

  it('counts a fee Paymob or Kashier reported as an actual fee, so profit drops by it', () => {
    const m = orderMoney({ ...base, fees: { lines: [fee('kashier', 'GATEWAY', 27.5)] } as never });
    expect(m.paymentFeesActual).toEqual({ amount: 27.5, known: 1, total: 1 });
    expect(m.paymentFeesEstimated.total).toBe(0);
    expect(m.codFee.total).toBe(0);
  });

  it('counts the courier COD fee once when two gateway names mean cash on delivery', () => {
    const fees = resolveOrderPaymentFees(
      {
        orderId: 'o1', createdAt: new Date('2026-03-01T10:00:00Z'), currencyCode: 'EGP', chargedTotal: 500, actualFees: [],
        gateways: [{ gatewayKey: 'cod', gatewayName: 'COD', amount: null }, { gatewayKey: 'cash_on_delivery', gatewayName: 'Cash on Delivery', amount: null }],
        courierCodFee: { status: 'KNOWN', amount: 12, reason: null, provider: 'BOSTA', shipments: 1, missing: 0 },
      },
      [],
    );
    const m = orderMoney({ ...base, fees });
    expect(m.codFee).toEqual({ amount: 12, known: 1, total: 1 });
    expect(m.paymentFeesActual).toEqual({ amount: 12, known: 1, total: 1 });
  });

  it('an order with no COD gateway has no COD fee to be unknown', () => {
    const m = orderMoney({ ...base, fees: { lines: [fee('shopify_payments', 'ESTIMATED', 30)] } as never });
    expect(m.codFee).toEqual({ amount: 0, known: 0, total: 0 });
  });
});

describe('CostPerDeliveredOrderService', () => {
  const money = (id: string, over: Partial<OrderMoney> = {}): OrderMoney => ({
    date: '2026-03-02',
    grossSales: knownValue(1000),
    discounts: knownValue(0),
    refunds: knownValue(0),
    shippingCharged: knownValue(0),
    shippingCost: knownValue(40),
    shippingSource: 'COURIER',
    cogsUnit: knownValue(300),
    cogsCustom: measure(),
    paymentFeesActual: knownValue(10),
    paymentFeesEstimated: measure(),
    codFee: knownValue(10),
    otherCosts: { SHIPPING: 4, OPERATIONS: 1, MARKETING: 99 },
    otherCostsUnknown: 0,
    otherCostsTotal: 3,
    ...over,
  });

  function setup(opts: { connectedSince: Date | null; byOrder: Array<[string, 'DELIVERED' | 'RETURNED' | 'FAILED' | 'CANCELLED' | null]>; fulfilled?: string[] }) {
    const rows = ['o1', 'o2', 'o3'].map((orderId) => ({ orderId, date: '2026-03-02', money: money(orderId), returnLossUnknown: false, returnLossRecognised: orderId === 'o3' ? 25 : 0 }));
    const moneyService = {
      resolveRange: vi.fn().mockResolvedValue({ store: { currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }, from: '2026-03-01', to: '2026-03-07', length: 7 }),
      comparisonPeriod: vi.fn(async (_store: string, from: string, to: string) => comparisonRange(from, to)),
      orderLevel: vi.fn().mockResolvedValue({ rows, shipping: { courierConnected: true, rows: [] }, counts: { total: 3, cancelled: 0, otherCurrency: 0, counted: 3 }, truncated: false }),
    };
    const outcomes = { orderOutcomes: vi.fn().mockResolvedValue({ connectedSince: opts.connectedSince, truncated: false, byOrder: new Map(opts.byOrder.map(([id, verified]) => [id, { verified, eventAt: null }])) }) };
    const repository = {
      orderDimensions: vi.fn().mockResolvedValue(new Map(rows.map((r) => [r.orderId, { regionKey: 'EG-C', fulfilled: (opts.fulfilled ?? []).includes(r.orderId), products: [{ productId: 'p1', title: 'Shirt' }] }]))),
    };
    return { service: new CostPerDeliveredOrderService(moneyService as never, outcomes, repository as never), rows, moneyService };
  }

  it('with a courier, only courier-confirmed orders are delivered and a returned parcel makes the rest dearer', async () => {
    const { service } = setup({ connectedSince: new Date('2026-01-01'), byOrder: [['o1', 'DELIVERED'], ['o2', 'DELIVERED'], ['o3', 'FAILED']] });
    const out = await service.read('s1', { days: 7, compare: false } as never);
    expect(out.courier.connected).toBe(true);
    expect(out.basis.deliveredBasis).toBe('COURIER_CONFIRMED');
    expect(out.total.deliveredOrders).toBe(2);
    // shipping 3 x 40, COD 3 x 10, packaging 3 x 5 (SHIPPING + OPERATIONS only), return loss 25
    expect(out.total.knownTotal).toBe(120 + 30 + 15 + 25);
    expect(out.total.value).toBe(95);
    expect(out.comparison).toBeNull();
  });

  it('without a courier, Shopify fulfilment stands in and the basis says Assumed', async () => {
    const { service } = setup({ connectedSince: null, byOrder: [], fulfilled: ['o1', 'o2'] });
    const out = await service.read('s1', { days: 7, compare: false } as never);
    expect(out.courier.connected).toBe(false);
    expect(out.basis.deliveredBasis).toBe('ASSUMED');
    expect(out.total.deliveredOrders).toBe(2);
  });

  it('an order the courier has no shipment for is not delivered once a courier is connected', async () => {
    const { service } = setup({ connectedSince: new Date('2026-01-01'), byOrder: [['o1', 'DELIVERED']], fulfilled: ['o1', 'o2', 'o3'] });
    const out = await service.read('s1', { days: 7, compare: false } as never);
    expect(out.total.deliveredOrders).toBe(1);
  });

  it('agrees with the Money statement on shipping and payment fees for the same orders', async () => {
    const { service, rows } = setup({ connectedSince: new Date('2026-01-01'), byOrder: [['o1', 'DELIVERED'], ['o2', 'DELIVERED'], ['o3', 'DELIVERED']] });
    const out = await service.read('s1', { days: 7, compare: false } as never);
    const statement = buildMoneyStatement({ from: '2026-03-01', to: '2026-03-07', groupBy: 'month', orders: rows.map((r) => r.money), days: [], noAdChannels: true }).total;
    expect(out.total.components.shipping.knownAmount).toBe(statement.costs.shippingCost.knownAmount);
    // The COD fee sits inside the Money payment-fee line.
    expect(out.total.components.codFee.knownAmount).toBeLessThanOrEqual(statement.costs.paymentFees.knownAmount);
    expect(out.total.components.codFee.knownAmount).toBe(30);
  });

  it('compares with the previous period of the same length', async () => {
    const { service, moneyService } = setup({ connectedSince: null, byOrder: [], fulfilled: ['o1'] });
    const out = await service.read('s1', { days: 7, compare: true } as never);
    expect(out.comparison?.range).toEqual({ from: '2026-02-22', to: '2026-02-28' });
    expect(moneyService.orderLevel).toHaveBeenCalledTimes(2);
  });
});
