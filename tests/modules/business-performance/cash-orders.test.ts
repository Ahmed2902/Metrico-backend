import { describe, expect, it } from 'vitest';

import { cashOrderOf, collectionOf, paymentMethodOf, type CashOrderRow, type CashShipment } from '../../../src/modules/business-performance/cash-orders.js';

const shipment = (over: Partial<CashShipment> = {}): CashShipment => ({
  shipmentId: 's1', provider: 'BOSTA', kind: 'FORWARD', status: 'IN_TRANSIT', statusOccurredAt: new Date('2026-03-05T10:00:00Z'), successorShipmentId: null, superseded: false,
  everDelivered: false, deliveredAt: null, codAmount: null, currencyCode: 'EGP', shippingFee: 30, codFee: 5, ...over,
});
const row = (over: Partial<CashOrderRow> = {}): CashOrderRow => ({ orderId: 'o1', createdAt: new Date('2026-03-01T10:00:00Z'), financialStatus: 'PENDING', total: 500, refunds: [], gatewayKeys: ['cash_on_delivery_cod'], shipments: [], ...over });
const none = new Set<string>();
const context = (over = {}) => ({ currency: 'EGP', timeZone: 'Africa/Cairo', connectedSince: null as Date | null, paidThroughGateway: none as ReadonlySet<string>, ...over });
const costs = { date: '2026-03-01', costs: 40 as number | null, returnShipping: undefined as number | null | undefined };
const cash = (over: Partial<CashOrderRow> = {}, ctx = {}, cost = {}) => cashOrderOf(row(over), { ...costs, ...cost }, context(ctx));

describe('how an order was paid', () => {
  it('reads the gateways first', () => {
    expect(paymentMethodOf(row(), none)).toBe('COD');
    expect(paymentMethodOf(row({ gatewayKeys: ['paymob'] }), none)).toBe('CARD');
    expect(paymentMethodOf(row({ gatewayKeys: ['paymob', 'gift_card'] }), none)).toBe('CARD');
    expect(paymentMethodOf(row({ gatewayKeys: ['paymob', 'cash_on_delivery_cod'] }), none)).toBeNull();
    // A card gateway wins over a parcel that says cash on delivery.
    expect(paymentMethodOf(row({ gatewayKeys: ['paymob'], shipments: [shipment({ codAmount: 500 })] }), none)).toBe('CARD');
  });

  it('without a gateway uses the parcel or a matched payment, and never the financial status', () => {
    const bare = { gatewayKeys: [] };
    expect(paymentMethodOf(row({ ...bare, shipments: [shipment({ codAmount: 500 })] }), none)).toBe('COD');
    expect(paymentMethodOf(row(bare), new Set(['o1']))).toBe('CARD');
    expect(paymentMethodOf(row({ ...bare, shipments: [shipment({ codAmount: 500 })] }), new Set(['o1']))).toBeNull();
    for (const financialStatus of ['PAID', 'PENDING', null]) expect(paymentMethodOf(row({ ...bare, financialStatus }), none)).toBeNull();
    expect(paymentMethodOf(row({ ...bare, shipments: [shipment({ codAmount: 0 })] }), none)).toBeNull();
    expect(paymentMethodOf(row({ ...bare, shipments: [shipment({ codAmount: 500, status: 'CANCELLED' })] }), none)).toBeNull();
  });
});

describe('an order as cash', () => {
  it('counts what the customer paid before refunds, and keeps the refunds apart', () => {
    const paid = { gatewayKeys: ['paymob'], financialStatus: 'PARTIALLY_REFUNDED', total: 400, refunds: [{ amount: 100, currency: 'EGP' }] };
    expect(cash(paid)).toEqual({ date: '2026-03-01', method: 'CARD', receipt: 500, refunded: 100, costs: 40, delivery: null });
    expect(cash({ ...paid, refunds: [{ amount: null, currency: 'EGP' }] })!.receipt).toBeNull();
    expect(cash({ ...paid, refunds: [{ amount: 2, currency: 'USD' }] })!.receipt).toBeNull();
    expect(cash({ ...paid, total: null })!.receipt).toBeNull();
  });

  it('a card order that was not paid moves no money; one paid in part has an unknown amount', () => {
    for (const financialStatus of ['PENDING', 'AUTHORIZED', 'VOIDED', 'EXPIRED']) expect(cash({ gatewayKeys: ['paymob'], financialStatus }), financialStatus).toBeNull();
    expect(cash({ gatewayKeys: ['paymob'], financialStatus: 'PARTIALLY_PAID' })!.receipt).toBeNull();
    expect(cash({ financialStatus: 'VOIDED' })).toBeNull();
    expect(cash()).toMatchObject({ method: 'COD', receipt: 500 });
  });

  it('uses what the courier collects only when its currency is known to be the store’s', () => {
    expect(cash({ shipments: [shipment({ codAmount: 450 })] })!.receipt).toBe(450);
    expect(cash({ shipments: [shipment({ codAmount: 450, currencyCode: null })] })!.receipt).toBe(500);
    expect(cash({ shipments: [shipment({ codAmount: 450 }), shipment({ codAmount: 50 })] })!.receipt).toBe(500);
    // A parcel replaced by another one is not collected twice.
    expect(cash({ shipments: [shipment({ codAmount: 450, superseded: true, successorShipmentId: 'x' }), shipment({ codAmount: 450 })] })!.receipt).toBe(450);
  });

  it('dates a delivery in the store’s own day', () => {
    // 22:30 UTC on 5 March is 00:30 on 6 March in Cairo.
    const at = new Date('2026-03-05T22:30:00Z');
    expect(cash({ shipments: [shipment({ status: 'DELIVERED', statusOccurredAt: at })] })!.delivery).toEqual({ state: 'DELIVERED', date: '2026-03-06' });
    expect(cash({ shipments: [shipment({ status: 'DELIVERED', statusOccurredAt: null })] })!.delivery).toEqual({ state: 'DELIVERED', date: null });
  });

  it('tells collected, not collected, still moving and never sent apart', () => {
    const back = [shipment({ status: 'DELIVERY_FAILED' }), shipment({ shipmentId: 's2', kind: 'RETURN_TO_SENDER', status: 'RETURNED', shippingFee: 12 })];
    expect(cash({ shipments: back })).toMatchObject({ delivery: { state: 'NOT_COLLECTED', date: '2026-03-05' }, costs: 52 });
    expect(cash({ shipments: [shipment({ status: 'EXCEPTION' })] })!.delivery).toEqual({ state: 'ON_THE_WAY' });
    expect(cash({ shipments: [shipment({ status: 'CANCELLED' })] })).toBeNull();
    expect(cash()!.delivery).toBeNull();
    expect(cash({}, { connectedSince: new Date('2026-02-01T00:00:00Z') })!.delivery).toEqual({ state: 'NO_PARCEL_YET' });
    expect(cash({}, { connectedSince: new Date('2026-03-02T00:00:00Z') })!.delivery).toBeNull();
  });

  it('an order the customer sent back after delivery was collected, on its delivery day', () => {
    const sentBack = [shipment({ status: 'DELIVERED', statusOccurredAt: new Date('2026-03-16T10:00:00Z') }), shipment({ shipmentId: 's2', kind: 'CUSTOMER_RETURN', status: 'RETURNED', statusOccurredAt: new Date('2026-03-18T10:00:00Z'), shippingFee: 12 })];
    expect(cash({ shipments: sentBack })!.delivery).toEqual({ state: 'DELIVERED', date: '2026-03-16' });
    const cameBack = shipment({ status: 'RETURNED', everDelivered: true, deliveredAt: new Date('2026-03-16T10:00:00Z'), statusOccurredAt: new Date('2026-03-18T10:00:00Z'), shippingFee: 12 });
    expect(cash({ shipments: [cameBack] })!.delivery).toEqual({ state: 'DELIVERED', date: '2026-03-16' });
    expect(cash({ shipments: [{ ...cameBack, deliveredAt: null }] })!.delivery).toEqual({ state: 'DELIVERED', date: null });
  });

  it('return shipping: the recorded cost, else the courier’s fee, else unknown; never both', () => {
    const back = (shippingFee: number | null) => [shipment({ status: 'DELIVERY_FAILED' }), shipment({ kind: 'RETURN_TO_SENDER', status: 'RETURNED', shippingFee })];
    expect(cash({ shipments: back(12) }, {}, { returnShipping: 15 })!.costs).toBe(55);
    expect(cash({ shipments: back(12) })!.costs).toBe(52);
    expect(cash({ shipments: back(null) })).toMatchObject({ costs: null, unknownCosts: ['COURIER_RETURN'] });
    expect(cash({ shipments: back(null) }, {}, { costs: null, unknownCosts: ['COURIER_SHIPPING'] })!.unknownCosts).toEqual(['COURIER_SHIPPING', 'COURIER_RETURN']);
    expect(cash({ shipments: back(12) }, {}, { returnShipping: null })!.costs).toBeNull();
    expect(cash({}, {}, { costs: null })!.costs).toBeNull();
  });
});

describe('the collection rate', () => {
  const delivered = (i: number, over = {}) => row({ orderId: `d${i}`, shipments: [shipment({ status: 'DELIVERED', statusOccurredAt: new Date('2026-03-04T10:00:00Z') })], ...over });
  const refused = (i: number) => row({ orderId: `r${i}`, shipments: [shipment({ status: 'RETURNED' })] });
  const many = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));

  it('is 1 less the share that came back, over cash on delivery orders only', () => {
    // 24 delivered, 6 came back: 6 of 30 = 20%. Card orders and open parcels do not count. 1 to 4 March is 3 days.
    const rows = [...many(24, (i) => delivered(i)), ...many(6, refused), ...many(20, (i) => delivered(100 + i, { gatewayKeys: ['paymob'] })), row({ shipments: [shipment()] })];
    expect(collectionOf(rows, none)).toEqual({ rate: 0.8, transitDays: 3, finished: 30 });
  });

  it('needs 30 finished orders, and is never 100% for want of them', () => {
    expect(collectionOf(many(29, (i) => delivered(i)), none)).toEqual({ rate: null, transitDays: 3, finished: 29 });
    expect(collectionOf([], none)).toEqual({ rate: null, transitDays: null, finished: 0 });
  });

  it('counts an order returned after delivery as collected: its refund is on the refunds line', () => {
    const returned = many(30, (i) => row({ orderId: `c${i}`, shipments: [shipment({ status: 'DELIVERED' }), shipment({ kind: 'CUSTOMER_RETURN', status: 'RETURNED' })] }));
    expect(collectionOf(returned, none).rate).toBe(1);
  });
});
