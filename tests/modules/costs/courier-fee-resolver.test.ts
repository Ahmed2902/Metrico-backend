import { describe, expect, it } from 'vitest';

import { isCodGateway, resolveCourierCodFee, resolveCourierReturnFee, resolveCourierShippingFee, type CourierFeeShipment } from '../../../src/modules/costs/courier-fee-resolver.js';
import { resolveOrderPaymentFees, summarisePaymentFees, type FeeRuleRow } from '../../../src/modules/costs/payment-fee-resolver.js';
import { resolveOrderShipping, summariseShipping, type ShippingOrderInput, type ShippingSettingRow } from '../../../src/modules/costs/shipping-resolver.js';

const ship = (over: Partial<CourierFeeShipment> = {}): CourierFeeShipment => ({ shipmentId: 's1', provider: 'BOSTA', kind: 'FORWARD', status: 'DELIVERED', shippingFee: 45, codFee: 8, currencyCode: 'EGP', superseded: false, ...over });

describe('courier fee resolver (AHM-211)', () => {
  it('sums the delivery legs of an order (forward and exchange), in the order currency', () => {
    expect(resolveCourierShippingFee('EGP', [ship(), ship({ shipmentId: 's2', kind: 'EXCHANGE', shippingFee: 30 })])).toMatchObject({ status: 'KNOWN', amount: 75, provider: 'BOSTA', shipments: 2 });
    expect(resolveCourierCodFee('EGP', [ship(), ship({ shipmentId: 's2', kind: 'EXCHANGE', codFee: 2 })])).toMatchObject({ status: 'KNOWN', amount: 10 });
  });

  it('is Unknown, never zero or partial: no shipment, a missing fee, no currency, another currency', () => {
    expect(resolveCourierShippingFee('EGP', [])).toMatchObject({ status: 'UNKNOWN', amount: null, reason: 'NO_LINKED_SHIPMENT' });
    expect(resolveCourierShippingFee('EGP', [ship(), ship({ shipmentId: 's2', shippingFee: null })])).toMatchObject({ status: 'UNKNOWN', amount: null, reason: 'COURIER_FEE_MISSING', missing: 1, shipments: 2 });
    expect(resolveCourierShippingFee('EGP', [ship({ currencyCode: null })])).toMatchObject({ status: 'UNKNOWN', reason: 'CURRENCY_UNKNOWN' });
    expect(resolveCourierShippingFee('EGP', [ship({ currencyCode: 'USD' })])).toMatchObject({ status: 'UNKNOWN', reason: 'CURRENCY_MISMATCH' });
    expect(resolveCourierCodFee('EGP', [ship({ codFee: null })])).toMatchObject({ status: 'UNKNOWN', reason: 'COURIER_FEE_MISSING' });
  });

  it('leaves out replaced and cancelled shipments, cash collections and return legs from the delivery cost', () => {
    const legs = [ship(), ship({ shipmentId: 'old', superseded: true, shippingFee: 99 }), ship({ shipmentId: 'x', status: 'CANCELLED', shippingFee: 99 }), ship({ shipmentId: 'c', kind: 'CASH_COLLECTION', shippingFee: 99 }), ship({ shipmentId: 'r', kind: 'RETURN_TO_SENDER', shippingFee: 20 })];
    expect(resolveCourierShippingFee('EGP', legs)).toMatchObject({ status: 'KNOWN', amount: 45, shipments: 1 });
    // Only cancelled or replaced shipments: nothing live is linked.
    expect(resolveCourierShippingFee('EGP', [ship({ superseded: true })])).toMatchObject({ reason: 'NO_LINKED_SHIPMENT' });
  });

  it('prices the return legs separately, and says NONE when there was no return', () => {
    expect(resolveCourierReturnFee('EGP', [ship()])).toMatchObject({ status: 'NONE', amount: null, reason: null });
    expect(resolveCourierReturnFee('EGP', [ship(), ship({ shipmentId: 'r', kind: 'RETURN_TO_SENDER', shippingFee: 20 }), ship({ shipmentId: 'r2', kind: 'CUSTOMER_RETURN', shippingFee: 15 })])).toMatchObject({ status: 'KNOWN', amount: 35, shipments: 2 });
    expect(resolveCourierReturnFee('EGP', [ship({ kind: 'RETURN_TO_SENDER', shippingFee: null })])).toMatchObject({ status: 'UNKNOWN', reason: 'COURIER_FEE_MISSING' });
  });

  it('recognises a cash-on-delivery gateway', () => {
    for (const key of ['cash_on_delivery_cod', 'cod', 'cash_on_delivery', 'paymob_cod', 'الدفع_عند_الاستلام', 'الدفع_عند_الإستلام', 'الدفع_عند_استلام_الطلب', 'الدفع_عند_إستلام_الطلب', 'الدفع_عند_التوصيل', 'نقدا_عند_توصيل_الطلب']) expect(isCodGateway(key), key).toBe(true);
    for (const key of ['paymob', 'shopify_payments', 'codex_pay', 'discount', 'تحويل_بنكي', 'التوصيل', 'استلام_من_الفرع']) expect(isCodGateway(key), key).toBe(false);
  });
});

const order = (over: Partial<ShippingOrderInput> = {}): ShippingOrderInput => ({ orderId: 'o1', createdAt: new Date('2026-03-10T12:00:00Z'), currencyCode: 'EGP', charged: 60, regionKey: 'EG-C', regionName: 'Cairo', ...over });
const courierSetting: ShippingSettingRow = { id: 's', source: 'COURIER', defaultAmount: null, currencyCode: null, effectiveFrom: new Date('2026-03-08T00:00:00Z'), effectiveUntil: null, rates: {} };
const oldSetting: ShippingSettingRow = { id: 'o', source: 'MERCHANT_RULE', defaultAmount: 50, currencyCode: 'EGP', effectiveFrom: new Date('2026-01-01T00:00:00Z'), effectiveUntil: new Date('2026-03-08T00:00:00Z'), rates: {} };

describe('COURIER shipping source (AHM-211)', () => {
  it('uses the courier fee labelled with the courier, with shipping profit/loss against what the customer paid', () => {
    const r = resolveOrderShipping(order({ courierShipments: [ship()] }), [courierSetting]);
    expect(r).toMatchObject({ source: 'COURIER', sourceLabel: 'Courier fees (Bosta)', cost: 45, profitLoss: 15, status: 'KNOWN', reason: null });
  });

  it('is Unknown with the reason when fees are missing, and never falls back to the customer charge', () => {
    expect(resolveOrderShipping(order({ courierShipments: [] }), [courierSetting])).toMatchObject({ cost: null, profitLoss: null, status: 'UNKNOWN', reason: 'NO_LINKED_SHIPMENT' });
    expect(resolveOrderShipping(order({ courierShipments: [ship({ shippingFee: null })] }), [courierSetting])).toMatchObject({ cost: null, status: 'UNKNOWN', reason: 'COURIER_FEE_MISSING' });
  });

  it('only changes orders from the switch date: earlier orders keep their earlier source', () => {
    const settings = [oldSetting, courierSetting];
    expect(resolveOrderShipping(order({ createdAt: new Date('2026-03-07T12:00:00Z'), courierShipments: [ship()] }), settings)).toMatchObject({ source: 'MERCHANT_RULE', cost: 50 });
    expect(resolveOrderShipping(order({ createdAt: new Date('2026-03-09T12:00:00Z'), courierShipments: [ship()] }), settings)).toMatchObject({ source: 'COURIER', cost: 45 });
  });

  it('counts the unknown orders by reason for Data quality', () => {
    const orders = [
      resolveOrderShipping(order({ orderId: 'a', courierShipments: [ship()] }), [courierSetting]),
      resolveOrderShipping(order({ orderId: 'b', courierShipments: [] }), [courierSetting]),
      resolveOrderShipping(order({ orderId: 'c', courierShipments: [ship({ shippingFee: null })] }), [courierSetting]),
    ];
    expect(summariseShipping(orders)).toMatchObject({ knownOrders: 1, unknownOrders: 2, totalCost: null, knownCost: 45, unknownByReason: { NO_LINKED_SHIPMENT: 1, COURIER_FEE_MISSING: 1 } });
  });
});

const rules: FeeRuleRow[] = [{ gatewayKey: 'cash_on_delivery_cod', displayName: 'COD', percent: 0, fixedAmount: 10, currencyCode: 'EGP', effectiveFrom: new Date('2026-01-01T00:00:00Z'), effectiveUntil: null, version: 1 }];
const codOrder = (courierCodFee: ReturnType<typeof resolveCourierCodFee> | null) => ({ orderId: 'o1', createdAt: new Date('2026-03-10T12:00:00Z'), currencyCode: 'EGP', chargedTotal: 500, gateways: [{ gatewayKey: 'cash_on_delivery_cod', gatewayName: 'Cash on Delivery (COD)', amount: null }], actualFees: [], courierCodFee });

describe('COD fee from the courier (AHM-211)', () => {
  it('uses the courier’s COD fee, labelled by courier, in preference to a merchant estimate', () => {
    const r = resolveOrderPaymentFees(codOrder(resolveCourierCodFee('EGP', [ship({ codFee: 8 })])), rules);
    expect(r.lines[0]).toMatchObject({ source: 'COURIER', amount: 8, basis: { courier: 'Bosta', courierShipments: 1 } });
    expect(r).toMatchObject({ total: 8, status: 'KNOWN' });
    expect(summarisePaymentFees([r])).toMatchObject({ courier: 8, actual: 0, estimated: 0, knownSubtotal: 8, total: 8 });
  });

  it('keeps the merchant rule when the courier reported no COD fee, and is Unknown without one', () => {
    const missing = resolveCourierCodFee('EGP', [ship({ codFee: null })]);
    expect(resolveOrderPaymentFees(codOrder(missing), rules).lines[0]).toMatchObject({ source: 'ESTIMATED', amount: 10 });
    expect(resolveOrderPaymentFees(codOrder(null), []).lines[0]).toMatchObject({ source: 'UNKNOWN', reason: 'NO_RULE' });
  });

  it('counts the courier’s COD fee once when two gateway names mean cash on delivery', () => {
    const o = { ...codOrder(resolveCourierCodFee('EGP', [ship({ codFee: 8 })])), gateways: [{ gatewayKey: 'cash_on_delivery_cod', gatewayName: 'Cash on Delivery (COD)', amount: null }, { gatewayKey: 'الدفع_عند_الاستلام', gatewayName: 'الدفع عند الاستلام', amount: null }] };
    const r = resolveOrderPaymentFees(o, rules);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatchObject({ gatewayName: 'Cash on Delivery (COD) + الدفع عند الاستلام', source: 'COURIER', amount: 8 });
    expect(r).toMatchObject({ total: 8, status: 'KNOWN' });
  });

  it('never applies a courier COD fee to a non-COD gateway', () => {
    const o = { ...codOrder(resolveCourierCodFee('EGP', [ship()])), gateways: [{ gatewayKey: 'paymob', gatewayName: 'Paymob', amount: null }] };
    expect(resolveOrderPaymentFees(o, []).lines[0]).toMatchObject({ source: 'UNKNOWN' });
  });
});
