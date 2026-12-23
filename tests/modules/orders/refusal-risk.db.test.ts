import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { RefusalRiskService } from '../../../src/modules/orders/refusal-risk.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const NOW = new Date('2026-12-16T12:00:00.000Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const KEY = 'a'.repeat(64);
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

async function mkStore() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'R', myshopifyDomain: `risk-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const connection = await prisma.courierConnection.create({ data: { storeId: store.id, provider: 'BOSTA', credentialCiphertext: 'x' } });
  const order = (name: string, days: number, over: Record<string, unknown> = {}, gatewayKey = 'cash_on_delivery_cod') =>
    prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name, shopifyCreatedAt: ago(days), currencyCode: 'EGP', customerKey: KEY, displayFulfillmentStatus: 'UNFULFILLED', displayFinancialStatus: 'PENDING', paymentGateways: { create: { gatewayKey, gatewayName: gatewayKey, store: { connect: { id: store.id } } } }, ...over } as never });
  const ship = (orderId: string, status: string) => prisma.courierShipment.create({ data: { storeId: store.id, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: randomUUID(), kind: 'FORWARD', status, statusOccurredAt: ago(20), linkedOrderId: orderId } as never });
  return { store, order, ship };
}

describeDatabase('refusal risk with a real database', () => {
  it('flags only open COD orders, and only from the store’s own history', async () => {
    const a = await mkStore();
    const b = await mkStore();
    for (const [i, status] of ['RETURNED', 'RETURNED', 'DELIVERED'].entries()) await a.ship((await a.order(`#old${i}`, 30 + i, { displayFulfillmentStatus: 'FULFILLED' })).id, status);
    await a.order('#new', 1);
    await a.order('#card', 1, {}, 'card_payments');
    await a.order('#paid', 1, { displayFinancialStatus: 'PAID' });
    await a.order('#cancelled', 1, { cancelledAt: ago(0) });
    await a.ship((await a.order('#shipped', 1)).id, 'IN_TRANSIT');
    await b.order('#same-buyer-other-store', 1);

    const read = (id: string) => new RefusalRiskService(undefined, () => NOW).read(id);
    const mine = await read(a.store.id);
    expect(mine).toMatchObject({ state: 'AVAILABLE', openCodOrders: 1, orders: [{ name: '#new', refusedOrders: 2, finishedOrders: 3 }] });
    expect(mine.orders).toHaveLength(1);
    expect(JSON.stringify(mine)).not.toContain(KEY);
    expect((await read(b.store.id)).orders).toEqual([]);
  });
});
