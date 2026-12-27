import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { CourierReturnChargeService } from '../../../src/modules/costs/courier-return-charge.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const AT = new Date('2026-03-09T12:00:00.000Z');

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Return fees', myshopifyDomain: `rf-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const connection = await prisma.courierConnection.create({ data: { storeId: store.id, provider: 'BOSTA', credentialCiphertext: 'test-ciphertext', status: 'ACTIVE' } });
  const order = await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#1', shopifyCreatedAt: AT, currencyCode: 'EGP', currentTotalAmount: 500 } });
  const leg = (over: Record<string, unknown> = {}) =>
    prisma.courierShipment.create({
      data: { storeId: store.id, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: randomUUID(), kind: 'RETURN_TO_SENDER', status: 'RETURNED', linkedOrderId: order.id, currencyCode: 'EGP', shippingFeeAmount: 35, feeFinal: true, statusOccurredAt: AT, ...over } as never,
    });
  const costs = () => prisma.returnLossCost.findMany({ where: { storeId: store.id } });
  return { store, order, leg, costs };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.returnLossCost.deleteMany({ where: { storeId } });
    await prisma.courierShipment.deleteMany({ where: { storeId } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.courierConnection.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('Courier return fee as a return-loss cost with a real database (AHM-266)', () => {
  it('records one RETURN_SHIPPING cost for a returned parcel, once, however often the sweep runs', async () => {
    const s = await setup();
    const leg = await s.leg();
    const service = new CourierReturnChargeService();
    expect(await service.sweep(1000)).toBeGreaterThanOrEqual(1);
    expect(await service.sweep(1000)).toBe(0);
    const costs = await s.costs();
    expect(costs).toHaveLength(1);
    expect(costs[0]).toMatchObject({ orderId: s.order.id, component: 'RETURN_SHIPPING', source: 'BOSTA_CHARGE', currencyCode: 'EGP', evidenced: true, attachedTo: leg.id, eventId: `courier-return-fee:${leg.id}` });
    expect(Number(costs[0]!.amount)).toBe(35);
    expect(costs[0]!.confirmedAt?.toISOString()).toBe(AT.toISOString());
  });

  it('records nothing for a parcel still moving, a fee or currency the courier did not give, a replaced leg, or a zero fee', async () => {
    const s = await setup();
    await s.leg({ status: 'RETURN_IN_PROGRESS' });
    await s.leg({ shippingFeeAmount: null });
    await s.leg({ currencyCode: null });
    await s.leg({ shippingFeeAmount: 0 });
    await s.leg({ feeFinal: false });
    const newer = await s.leg({ shippingFeeAmount: null, status: 'IN_TRANSIT' });
    await s.leg({ successorShipmentId: newer.id });
    await new CourierReturnChargeService().sweep(1000);
    expect(await s.costs()).toHaveLength(0);
  });

  it('counts a customer return leg as well as a refused one', async () => {
    const s = await setup();
    await s.leg();
    await s.leg({ kind: 'CUSTOMER_RETURN', shippingFeeAmount: 30 });
    await new CourierReturnChargeService().sweep(1000);
    expect((await s.costs()).map((c) => Number(c.amount)).sort()).toEqual([30, 35]);
  });
});
