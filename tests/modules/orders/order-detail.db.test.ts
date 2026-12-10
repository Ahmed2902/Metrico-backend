import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { orderDetailService } from '../../../src/modules/orders/index.js';
import { shipmentDetailService } from '../../../src/modules/shipments/index.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Detail', myshopifyDomain: `dt-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  return store.id;
}
const order = (storeId: string, over: Record<string, unknown> = {}) =>
  prisma.order.create({ data: { storeId, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#1001', shopifyCreatedAt: new Date('2026-03-01T10:00:00Z'), currencyCode: 'EGP', currentTotalAmount: 500, displayFulfillmentStatus: 'FULFILLED', ...over } as never });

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
      await tx.order.deleteMany({ where: { storeId } });
      await tx.store.delete({ where: { id: storeId } });
    });
  }
});

describeDatabase('order detail with a real database', () => {
  it('without a courier or customer facts every missing section says why, and nothing reads as zero', async () => {
    const storeId = await setup();
    const o = await order(storeId);
    const detail = await orderDetailService.read(storeId, o.id);
    expect(detail.order.name).toBe('#1001');
    expect(detail.courier).toMatchObject({ state: 'UNAVAILABLE', code: 'NEEDS_COURIER' });
    expect(detail.region).toMatchObject({ state: 'UNAVAILABLE', code: 'REGION_NOT_CAPTURED' });
    expect(detail.customer).toMatchObject({ kind: 'UNKNOWN', orderNumber: null });
    expect(detail.flags).toEqual([]);
    expect(['AVAILABLE', 'UNAVAILABLE']).toContain(detail.costs.state);
  });

  it('with a courier, a fulfilled order without a shipment is flagged, and a linked shipment appears', async () => {
    const storeId = await setup();
    const connection = await prisma.courierConnection.create({ data: { storeId, provider: 'BOSTA', credentialCiphertext: 'x' } });
    const lonely = await order(storeId);
    expect((await orderDetailService.read(storeId, lonely.id)).flags.map((f) => f.code)).toEqual(['FULFILLED_NO_SHIPMENT']);

    const shipped = await order(storeId, { name: '#1002', customerOrderIndex: 2 });
    const shipment = await prisma.courierShipment.create({
      data: { storeId, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: randomUUID(), trackingNumber: 'T1', kind: 'FORWARD', status: 'DELIVERED', currencyCode: 'EGP', codAmount: 500, linkedOrderId: shipped.id },
    });
    const detail = await orderDetailService.read(storeId, shipped.id);
    expect(detail.flags).toEqual([]);
    expect(detail.customer).toMatchObject({ kind: 'RETURNING', orderNumber: 2 });
    expect(detail.courier).toMatchObject({ state: 'AVAILABLE', data: { outcome: 'DELIVERED' } });

    const sh = await shipmentDetailService.read(storeId, shipment.id);
    expect(sh).toMatchObject({ trackingNumber: 'T1', codAmount: 500, shippingFeeAmount: null, linkedOrder: { id: shipped.id } });
    expect(sh.unknown.shippingFee).toMatch(/not reported/);
    expect(sh.unknown.order).toBeNull();
  });

  it('404s an order from another store', async () => {
    const a = await setup();
    const b = await setup();
    const o = await order(a);
    await expect(orderDetailService.read(b, o.id)).rejects.toMatchObject({ statusCode: 404 });
  });
});
