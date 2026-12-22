import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { ReturnsService } from '../../../src/modules/shipments/returns.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const NOW = new Date('2026-03-10T10:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const storeIds: string[] = [];

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.courierShipment.updateMany({ where: { storeId }, data: { linkedOrderId: null } });
      await tx.courierShipmentEvent.deleteMany({ where: { storeId } });
      await tx.courierShipment.deleteMany({ where: { storeId } });
      await tx.courierConnection.deleteMany({ where: { storeId } });
      await tx.order.deleteMany({ where: { storeId } });
      await tx.store.delete({ where: { id: storeId } });
    });
  }
});

const mkStore = async () => {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Returns', myshopifyDomain: `ret-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const connection = await prisma.courierConnection.create({ data: { storeId: store.id, provider: 'BOSTA', credentialCiphertext: 'x', createdAt: ago(60) } });
  const order = () => prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#1', shopifyCreatedAt: ago(8), currencyCode: 'EGP', currentTotalAmount: 500 } });
  const leg = (orderId: string, over: Record<string, unknown>) => prisma.courierShipment.create({ data: { storeId: store.id, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: randomUUID(), kind: 'FORWARD', currencyCode: 'EGP', linkedOrderId: orderId, destinationCity: 'Cairo', ...over } as never });
  return { store, order, leg };
};

describeDatabase('returns with a real database', () => {
  it('counts a refused parcel through its return leg, and only for its own store', async () => {
    const a = await mkStore();
    const b = await mkStore();
    const delivered = await a.order();
    await a.leg(delivered.id, { status: 'DELIVERED', statusOccurredAt: ago(5) });
    const refused = await a.order();
    const sent = await a.leg(refused.id, { status: 'DELIVERY_FAILED', statusOccurredAt: ago(4), shippingFeeAmount: 60 });
    await prisma.courierShipmentEvent.create({ data: { storeId: a.store.id, shipmentId: sent.id, occurredAt: ago(4), rawType: 'SEND', rawState: '47', status: 'EXCEPTION', source: 'WEBHOOK', evidence: { exceptionReason: 'Customer refused' } } });
    await a.leg(refused.id, { kind: 'RETURN_TO_SENDER', status: 'RETURNED', statusOccurredAt: ago(2), shippingFeeAmount: 40 });

    const read = (id: string) => new ReturnsService(undefined, () => NOW).read(id, { days: 30 });
    expect(await read(a.store.id)).toMatchObject({ courierConnected: true, closedParcels: 2, returned: 1, returnRate: 50, cost: { total: 100 } });
    expect(await read(b.store.id)).toMatchObject({ closedParcels: 0, returned: 0, returnRate: null });
  });
});
