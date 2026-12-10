import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { BusinessPerformanceRepository } from '../../../src/modules/business-performance/business-performance.repository.js';
import { MoneyService } from '../../../src/modules/business-performance/money.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = () => new Date('2026-12-14T10:00:00Z');

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.courierShipmentOrderLink.deleteMany({ where: { storeId } });
      await tx.courierShipment.updateMany({ where: { storeId }, data: { linkedOrderId: null } });
      await tx.courierShipmentEvent.deleteMany({ where: { storeId } });
      await tx.courierShipment.deleteMany({ where: { storeId } });
      await tx.courierConnection.deleteMany({ where: { storeId } });
      await tx.order.deleteMany({ where: { storeId } });
      await tx.store.delete({ where: { id: storeId } });
    });
  }
});

describeDatabase('Money revenue basis with a real database (AHM-273)', () => {
  const service = () => new MoneyService(new BusinessPerformanceRepository(), undefined, undefined, undefined, undefined, undefined, NOW);
  const read = (storeId: string, from: string, to: string, basis: 'ORDER_PLACED' | 'DELIVERED') => service().read(storeId, { from, to, days: 7, groupBy: 'month', compare: false, basis } as never);

  async function store(courier: boolean) {
    const unique = randomUUID();
    const s = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Basis', myshopifyDomain: `basis-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
    storeIds.push(s.id);
    const connection = courier ? await prisma.courierConnection.create({ data: { storeId: s.id, provider: 'BOSTA', credentialCiphertext: 'x', createdAt: new Date('2026-11-01T00:00:00Z') } }) : null;
    return { storeId: s.id, connectionId: connection?.id ?? null };
  }
  const mkOrder = (storeId: string, name: string, created: string, fulfilled = 'FULFILLED') =>
    prisma.order.create({ data: { storeId, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name, shopifyCreatedAt: new Date(created), currencyCode: 'EGP', currentTotalAmount: '1000', currentSubtotalAmount: '1000', displayFinancialStatus: 'PENDING', displayFulfillmentStatus: fulfilled } });

  it('counts an order in the window where the courier delivered it, and lists undelivered orders as pending', async () => {
    const s = await store(true);
    const delivered = await mkOrder(s.storeId, '#1', '2026-12-04T10:00:00Z');
    const inTransit = await mkOrder(s.storeId, '#2', '2026-12-10T10:00:00Z', 'UNFULFILLED');
    const ship = (orderId: string, status: 'DELIVERED' | 'IN_TRANSIT') =>
      prisma.courierShipment.create({ data: { storeId: s.storeId, courierConnectionId: s.connectionId!, provider: 'BOSTA', providerShipmentId: randomUUID(), kind: 'FORWARD', status, statusOccurredAt: new Date('2026-12-12T09:00:00Z'), linkedOrderId: orderId } });
    const sh = await ship(delivered.id, 'DELIVERED');
    await prisma.courierShipmentEvent.create({ data: { storeId: s.storeId, shipmentId: sh.id, occurredAt: new Date('2026-12-12T09:00:00Z'), status: 'DELIVERED', source: 'WEBHOOK', rawType: 'SEND', rawState: '45' } });
    await ship(inTransit.id, 'IN_TRANSIT');

    // Window 1 (Dec 1-7): order #1 was placed in it but delivered on Dec 12.
    const w1Placed = await read(s.storeId, '2026-12-01', '2026-12-07', 'ORDER_PLACED');
    const w1Delivered = await read(s.storeId, '2026-12-01', '2026-12-07', 'DELIVERED');
    expect(w1Placed.total.orders).toBe(1);
    expect(w1Delivered.total.orders).toBe(0);
    expect(w1Delivered.revenueBasis.applied).toBe('DELIVERED');
    expect(w1Delivered.revenueBasis.pendingDelivery).toMatchObject({ orders: 0 });

    // Window 2 (Dec 8-14): delivered here, placed before it.
    const w2Delivered = await read(s.storeId, '2026-12-08', '2026-12-14', 'DELIVERED');
    expect(w2Delivered.total.orders).toBe(1);
    expect(w2Delivered.revenueBasis.deliveredBy).toBe('COURIER_CONFIRMED');
    expect(w2Delivered.revenueBasis.pendingDelivery).toMatchObject({ orders: 1 });
    expect(w2Delivered.courier.lineModes.revenue).toBe('DELIVERED_COURIER_CONFIRMED');
    const w2Placed = await read(s.storeId, '2026-12-08', '2026-12-14', 'ORDER_PLACED');
    expect(w2Placed.total.orders).toBe(1); // #2, placed Dec 10, in transit
    expect(w2Placed.revenueBasis.pendingDelivery).toBeNull();
  });

  it('without a courier, fulfilled orders are Assumed delivered and unfulfilled ones are pending', async () => {
    const s = await store(false);
    await mkOrder(s.storeId, '#1', '2026-12-04T10:00:00Z');
    await mkOrder(s.storeId, '#2', '2026-12-05T10:00:00Z', 'UNFULFILLED');
    const out = await read(s.storeId, '2026-12-01', '2026-12-07', 'DELIVERED');
    expect(out.total.orders).toBe(1);
    expect(out.revenueBasis.deliveredBy).toBe('ASSUMED');
    expect(out.revenueBasis.pendingDelivery).toMatchObject({ orders: 1 });
    expect(out.courier.lineModes.revenue).toBe('DELIVERED_ASSUMED');
  });

  it('the default basis does not change what the statement returns', async () => {
    const s = await store(false);
    await mkOrder(s.storeId, '#1', '2026-12-04T10:00:00Z');
    const a = await service().read(s.storeId, { from: '2026-12-01', to: '2026-12-07', days: 7, groupBy: 'month', compare: false } as never);
    expect(a.revenueBasis.applied).toBe('ORDER_PLACED');
    expect(a.courier.lineModes.revenue).toBe('ASSUMED_AT_ORDER_CREATION');
    expect(a.total.orders).toBe(1);
  });
});
