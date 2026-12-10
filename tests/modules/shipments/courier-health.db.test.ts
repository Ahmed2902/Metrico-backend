import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { CourierHealthService } from '../../../src/modules/shipments/courier-health.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = new Date('2026-03-10T10:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Health', myshopifyDomain: `hl-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const connection = await prisma.courierConnection.create({ data: { storeId: store.id, provider: 'BOSTA', credentialCiphertext: 'x', createdAt: ago(30) } });
  const order = (name: string, days: number, over: Record<string, unknown> = {}) =>
    prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name, shopifyCreatedAt: ago(days), currencyCode: 'EGP', currentTotalAmount: 500, displayFulfillmentStatus: 'FULFILLED', ...over } });
  const shipment = (over: Record<string, unknown> = {}) =>
    prisma.courierShipment.create({ data: { storeId: store.id, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: randomUUID(), trackingNumber: `T${randomUUID().slice(0, 4)}`, kind: 'FORWARD', status: 'DELIVERED', currencyCode: 'EGP', shippingFeeAmount: 45, codAmount: 500, ...over } as never });
  return { storeId: store.id, order, shipment };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.courierShipment.updateMany({ where: { storeId }, data: { successorShipmentId: null } });
    await prisma.courierShipment.deleteMany({ where: { storeId } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.courierConnection.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('Courier health with a real database (AHM-212)', () => {
  it('finds each kind of drift, with links, and leaves healthy rows alone', async () => {
    const s = await setup();
    const service = new CourierHealthService(undefined, () => NOW);

    // Healthy: fulfilled, shipped, delivered, fee reported, COD equals the total.
    const healthy = await s.order('#1', 6);
    await s.shipment({ linkedOrderId: healthy.id });
    // Fulfilled 5 days ago, never shipped; and one before the courier was connected, which is not checked.
    const lonely = await s.order('#2', 5);
    await s.order('#3', 90);
    await s.order('#4', 5, { displayFulfillmentStatus: 'UNFULFILLED' });
    await s.order('#5', 5, { cancelledAt: ago(4) });
    // Unlinked shipment, a stuck one, one with no fee, and a COD mismatch.
    const unlinked = await s.shipment({ linkedOrderId: null, createdAt: ago(4) });
    const stuckOrder = await s.order('#6', 12);
    const stuck = await s.shipment({ linkedOrderId: stuckOrder.id, status: 'IN_TRANSIT', statusOccurredAt: ago(9) });
    const feeOrder = await s.order('#7', 6);
    const noFee = await s.shipment({ linkedOrderId: feeOrder.id, shippingFeeAmount: null });
    const codOrder = await s.order('#8', 6);
    const mismatch = await s.shipment({ linkedOrderId: codOrder.id, codAmount: 350 });
    // A replaced shipment is not checked.
    const successor = await s.shipment({ linkedOrderId: healthy.id });
    await s.shipment({ linkedOrderId: null, createdAt: ago(9), successorShipmentId: successor.id });

    const out = await service.read(s.storeId);
    if (!out.courierConnected) throw new Error('expected a connected courier');
    const byCode = Object.fromEntries(out.items.map((i) => [i.code, i]));
    expect(Object.keys(byCode).sort()).toEqual(['COD_AMOUNT_MISMATCH', 'FULFILLED_ORDER_NO_SHIPMENT', 'SHIPMENT_FEE_MISSING', 'SHIPMENT_NO_ORDER', 'SHIPMENT_STUCK']);
    expect(byCode.FULFILLED_ORDER_NO_SHIPMENT!.links.map((l) => l.id)).toEqual([lonely.id]);
    expect(byCode.SHIPMENT_NO_ORDER!.links.map((l) => l.id)).toEqual([unlinked.id]);
    expect(byCode.SHIPMENT_STUCK!.links.map((l) => l.id)).toEqual([stuck.id]);
    expect(byCode.SHIPMENT_FEE_MISSING!.links.map((l) => l.id)).toEqual([noFee.id]);
    expect(byCode.COD_AMOUNT_MISMATCH!.links.map((l) => l.id)).toEqual([mismatch.id]);
  });

  it('has nothing to report without a connection, and reports nothing for a healthy store', async () => {
    const s = await setup();
    const service = new CourierHealthService(undefined, () => NOW);
    const healthy = await s.order('#1', 6);
    await s.shipment({ linkedOrderId: healthy.id });
    expect((await service.read(s.storeId)).items).toEqual([]);
    await prisma.courierShipment.deleteMany({ where: { storeId: s.storeId } });
    await prisma.courierConnection.deleteMany({ where: { storeId: s.storeId } });
    expect(await service.read(s.storeId)).toMatchObject({ courierConnected: false, items: [] });
  });
});
