import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { CourierOutcomesService } from '../../../src/modules/shipments/courier-outcomes.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = new Date('2026-03-10T10:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.courierShipmentOrderLink.deleteMany({ where: { storeId } });
      await tx.courierShipment.updateMany({ where: { storeId }, data: { linkedOrderId: null, successorShipmentId: null } });
      await tx.courierShipmentEvent.deleteMany({ where: { storeId } });
      await tx.courierShipment.deleteMany({ where: { storeId } });
      await tx.courierConnection.deleteMany({ where: { storeId } });
      await tx.orderRegion.deleteMany({ where: { storeId } });
      await tx.orderLineItem.deleteMany({ where: { order: { storeId } } });
      await tx.orderPaymentGateway.deleteMany({ where: { order: { storeId } } });
      await tx.order.deleteMany({ where: { storeId } });
      await tx.store.delete({ where: { id: storeId } });
    });
  }
});

describeDatabase('courier outcomes with a real database (AHM-213)', () => {
  it('counts delivered, returned and in-transit orders with region, delivery days and cash at risk', async () => {
    const unique = randomUUID();
    const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Outcomes', myshopifyDomain: `oc-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
    storeIds.push(store.id);
    const connection = await prisma.courierConnection.create({ data: { storeId: store.id, provider: 'BOSTA', credentialCiphertext: 'x', createdAt: ago(60) } });
    const mkOrder = (name: string, daysAgo: number, over: Record<string, unknown> = {}) =>
      prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name, shopifyCreatedAt: ago(daysAgo), currencyCode: 'EGP', currentTotalAmount: 500, displayFulfillmentStatus: 'FULFILLED', ...over } as never });
    const mkShipment = (orderId: string | null, over: Record<string, unknown>) =>
      prisma.courierShipment.create({ data: { storeId: store.id, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: randomUUID(), kind: 'FORWARD', currencyCode: 'EGP', codAmount: 500, linkedOrderId: orderId, ...over } as never });

    const delivered = await mkOrder('#1', 8);
    const deliveredShipment = await mkShipment(delivered.id, { status: 'DELIVERED', statusOccurredAt: ago(5) });
    await prisma.courierShipmentEvent.create({ data: { storeId: store.id, shipmentId: deliveredShipment.id, occurredAt: ago(5), rawType: 'x', rawState: '45', status: 'DELIVERED', source: 'WEBHOOK' } });
    await prisma.orderRegion.create({ data: { storeId: store.id, orderId: delivered.id, status: 'MATCHED', method: 'PROVINCE_CODE', countryCode: 'EG', regionKey: 'EG-C' } });
    const back = await mkOrder('#2', 8);
    await mkShipment(back.id, { status: 'RETURNED', statusOccurredAt: ago(2) });
    const moving = await mkOrder('#3', 3);
    await mkShipment(moving.id, { status: 'OUT_FOR_DELIVERY', statusOccurredAt: ago(1), codAmount: 300 });
    await mkOrder('#4', 2); // fulfilled after the courier was connected, no shipment
    await mkOrder('#5', 90); // before the courier was connected: not "no shipment" (also outside the range)
    await mkShipment(null, { status: 'IN_TRANSIT', createdAt: ago(1) });

    const out = await new CourierOutcomesService(undefined, () => NOW).read(store.id, { days: 30 });
    expect(out.funnel).toMatchObject({ DELIVERED: 1, RETURNED: 1, IN_PROGRESS: 1, NO_SHIPMENT: 1 });
    expect(out.final).toBe(2);
    expect(out.deliveryRate).toEqual({ state: 'AVAILABLE', value: 0.5, of: 2 });
    expect(out.returnToOriginRate.value).toBe(0.5);
    expect(out.averageDeliveryDays).toMatchObject({ state: 'AVAILABLE', value: 3, sample: 1 });
    expect(out.cashAtRisk.byCurrency).toEqual([{ currencyCode: 'EGP', amount: 300 }]);
    expect(out.unmatchedShipments).toBe(1);
    expect(out.byRegion.find((g) => g.key === 'EG-C')).toMatchObject({ label: 'Cairo', delivered: 1 });
    expect(out.byRegion.find((g) => g.key === 'UNKNOWN')).toMatchObject({ label: 'Unknown region' });

    // A refused order that was cancelled in Shopify afterwards is still a refusal. One that was cancelled before it left is no order.
    await mkShipment((await mkOrder('#6', 8, { cancelledAt: ago(1) })).id, { status: 'RETURNED', statusOccurredAt: ago(2) });
    await mkShipment((await mkOrder('#7', 8, { cancelledAt: ago(7) })).id, { status: 'CANCELLED' });
    // Paid online: the parcel has no cash and that is a known 0. Refused, with the way back as a parcel of its own: no cash comes from it.
    const paid = await mkOrder('#8', 3, { displayFinancialStatus: 'PAID', paymentGateways: { create: { storeId: store.id, gatewayKey: 'paymob', gatewayName: 'Paymob' } } });
    await mkShipment(paid.id, { status: 'IN_TRANSIT', codAmount: null, currencyCode: null });
    const refused = await mkOrder('#9', 4);
    await mkShipment(refused.id, { status: 'DELIVERY_FAILED', codAmount: 900 });
    await mkShipment(refused.id, { kind: 'RETURN_TO_SENDER', status: 'RETURN_IN_PROGRESS', codAmount: 0 });
    const later = await new CourierOutcomesService(undefined, () => NOW).read(store.id, { days: 30 });
    expect(later.funnel).toMatchObject({ DELIVERED: 1, RETURNED: 2 });
    expect(later.returnToOriginRate).toMatchObject({ of: 3 });
    expect(later.cashAtRisk).toMatchObject({ byCurrency: [{ currencyCode: 'EGP', amount: 300 }], shipmentsWithoutAmount: 0 });
  });
});
