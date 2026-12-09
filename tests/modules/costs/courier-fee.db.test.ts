import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { PaymentFeeService } from '../../../src/modules/costs/payment-fee.service.js';
import { ShippingCostService } from '../../../src/modules/costs/shipping.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const d = (iso: string) => new Date(`${iso}T12:00:00.000Z`);
const NOW = d('2026-03-10');

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Courier fees', myshopifyDomain: `cf-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const connection = await prisma.courierConnection.create({ data: { storeId: store.id, provider: 'BOSTA', credentialCiphertext: 'test-ciphertext', status: 'ACTIVE' } });
  const order = (at: string, gateway?: string) =>
    prisma.order.create({
      data: {
        storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#1', shopifyCreatedAt: d(at), currencyCode: 'EGP', currentShippingAmount: 60, currentTotalAmount: 500,
        ...(gateway ? { paymentGateways: { create: { storeId: store.id, gatewayKey: gateway, gatewayName: 'Cash on Delivery (COD)' } } } : {}),
      },
    });
  const shipment = (orderId: string | null, over: Record<string, unknown> = {}) =>
    prisma.courierShipment.create({ data: { storeId: store.id, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: randomUUID(), kind: 'FORWARD', status: 'DELIVERED', linkedOrderId: orderId, currencyCode: 'EGP', shippingFeeAmount: 45, codFeeAmount: 8, ...over } as never });
  return { storeId: store.id, order, shipment };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.courierShipment.updateMany({ where: { storeId }, data: { successorShipmentId: null } });
    await prisma.courierShipment.deleteMany({ where: { storeId } });
    await prisma.orderPaymentGateway.deleteMany({ where: { storeId } });
    await prisma.paymentFeeRule.deleteMany({ where: { storeId } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.shippingCostSetting.deleteMany({ where: { storeId } });
    await prisma.courierConnection.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('Courier fees as costs with a real database (AHM-211)', () => {
  it('prices an order’s shipping from its linked shipments, only from the switch date', async () => {
    const s = await setup();
    const before = await s.order('2026-03-05');
    const after = await s.order('2026-03-09');
    await s.shipment(before.id);
    await s.shipment(after.id);
    const shipping = new ShippingCostService(undefined, () => NOW);
    await shipping.setSetting(s.storeId, null, { source: 'MERCHANT_RULE', defaultAmount: 50, effectiveFrom: d('2026-03-01') });
    await shipping.setSetting(s.storeId, null, { source: 'COURIER', effectiveFrom: d('2026-03-08') });
    expect(await shipping.orderShipping(s.storeId, before.id)).toMatchObject({ source: 'MERCHANT_RULE', cost: 50 });
    expect(await shipping.orderShipping(s.storeId, after.id)).toMatchObject({ source: 'COURIER', sourceLabel: 'Courier fees (Bosta)', cost: 45, profitLoss: 15, status: 'KNOWN' });
  });

  it('prices every order of a period on courier fees, the same rows the Money statement reads', async () => {
    const s = await setup();
    const first = await s.order('2026-03-08');
    const second = await s.order('2026-03-09');
    const unlinked = await s.order('2026-03-09');
    await s.shipment(first.id, { shippingFeeAmount: 40 });
    await s.shipment(second.id, { shippingFeeAmount: 55 });
    const shipping = new ShippingCostService(undefined, () => NOW);
    await shipping.setSetting(s.storeId, null, { source: 'COURIER', effectiveFrom: d('2026-03-01') });
    const { rows } = await shipping.rangeRows(s.storeId, '2026-03-01', '2026-03-10');
    const byOrder = new Map(rows.map((row) => [row.orderId, row]));
    expect(byOrder.get(first.id)).toMatchObject({ source: 'COURIER', status: 'KNOWN', cost: 40 });
    expect(byOrder.get(second.id)).toMatchObject({ source: 'COURIER', status: 'KNOWN', cost: 55 });
    // An order with no linked parcel is Unknown, never zero.
    expect(byOrder.get(unlinked.id)).toMatchObject({ status: 'UNKNOWN', cost: null, reason: 'NO_LINKED_SHIPMENT' });
  });

  it('leaves the cost Unknown, and flags Data quality, for a missing fee or an unlinked order; a replaced shipment is not counted twice', async () => {
    const s = await setup();
    const priced = await s.order('2026-03-09');
    const noFee = await s.order('2026-03-09');
    const unlinked = await s.order('2026-03-09');
    const replaced = await s.order('2026-03-09');
    await s.shipment(priced.id);
    await s.shipment(noFee.id, { shippingFeeAmount: null });
    const newer = await s.shipment(replaced.id, { shippingFeeAmount: 45 });
    await s.shipment(replaced.id, { shippingFeeAmount: 99, successorShipmentId: newer.id });
    const shipping = new ShippingCostService(undefined, () => NOW);
    await shipping.setSetting(s.storeId, null, { source: 'COURIER', effectiveFrom: d('2026-03-01') });
    expect(await shipping.orderShipping(s.storeId, replaced.id)).toMatchObject({ cost: 45, status: 'KNOWN' });
    expect(await shipping.orderShipping(s.storeId, noFee.id)).toMatchObject({ cost: null, reason: 'COURIER_FEE_MISSING' });
    expect(await shipping.orderShipping(s.storeId, unlinked.id)).toMatchObject({ cost: null, reason: 'NO_LINKED_SHIPMENT' });
    const summary = await shipping.summary(s.storeId, { from: '2026-03-01', to: '2026-03-10', days: 10 });
    expect(summary).toMatchObject({ orders: 4, knownOrders: 2, unknownOrders: 2, knownCost: 90, totalCost: null });
    expect(summary.dataQuality.map((q) => q.code).sort()).toEqual(['COURIER_FEE_MISSING', 'COURIER_SHIPMENT_NOT_LINKED']);
  });

  it('feeds the courier’s COD fee into payment fees with the courier as the source, and falls back to the merchant rule without one', async () => {
    const s = await setup();
    const withFee = await s.order('2026-03-09', 'cash_on_delivery_cod');
    const withoutFee = await s.order('2026-03-09', 'cash_on_delivery_cod');
    await s.shipment(withFee.id, { codFeeAmount: 8 });
    await s.shipment(withoutFee.id, { codFeeAmount: null });
    await prisma.paymentFeeRule.create({ data: { storeId: s.storeId, gatewayKey: 'cash_on_delivery_cod', displayName: 'COD', version: 1, percent: 0, fixedAmount: 10, currencyCode: 'EGP', effectiveFrom: d('2026-01-01') } });
    const fees = new PaymentFeeService(undefined, () => NOW);
    expect((await fees.orderFees(s.storeId, withFee.id)).lines[0]).toMatchObject({ source: 'COURIER', amount: 8, basis: { courier: 'Bosta' } });
    expect((await fees.orderFees(s.storeId, withoutFee.id)).lines[0]).toMatchObject({ source: 'ESTIMATED', amount: 10 });
    const summary = await fees.summary(s.storeId, { from: '2026-03-01', to: '2026-03-10', days: 10 });
    expect(summary).toMatchObject({ courier: 8, estimated: 10, actual: 0, knownSubtotal: 18, total: 18 });
  });
});
