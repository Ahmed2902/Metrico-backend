import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];

async function createStore() {
  const unique = randomUUID();
  const store = await prisma.store.create({
    data: {
      shopifyShopId: `gid://shopify/Shop/${unique}`,
      name: 'Courier model test',
      myshopifyDomain: `courier-${unique}.myshopify.com`,
      currencyCode: 'EGP',
      ianaTimezone: 'Africa/Cairo',
    },
  });
  storeIds.push(store.id);
  const connection = await prisma.courierConnection.create({
    data: { storeId: store.id, provider: 'BOSTA', credentialCiphertext: 'test-ciphertext' },
  });
  return { store, connection };
}

async function createOrder(storeId: string, n: number) {
  return prisma.order.create({
    data: {
      storeId,
      shopifyOrderId: `gid://shopify/Order/${randomUUID()}-${n}`,
      name: `#${1000 + n}`,
      shopifyCreatedAt: new Date('2026-12-01T10:00:00Z'),
      currencyCode: 'EGP',
    },
  });
}

async function createShipment(
  storeId: string,
  courierConnectionId: string,
  providerShipmentId = randomUUID(),
) {
  return prisma.courierShipment.create({
    data: { storeId, courierConnectionId, provider: 'BOSTA', providerShipmentId },
  });
}

/** Removes everything a test created, the way the privacy purge does (history deletes need the setting). */
async function purge(storeId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
    await tx.courierShipmentOrderLink.deleteMany({ where: { storeId } });
    await tx.courierShipmentEvent.deleteMany({ where: { storeId } });
    await tx.courierShipment.updateMany({ where: { storeId }, data: { successorShipmentId: null } });
    await tx.courierShipment.deleteMany({ where: { storeId } });
    await tx.courierConnection.deleteMany({ where: { storeId } });
    await tx.order.deleteMany({ where: { storeId } });
    await tx.store.delete({ where: { id: storeId } });
  });
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) await purge(storeId);
});

describeDatabase('courier data model (AHM-205)', () => {
  it('keeps one shipment per store, provider and provider shipment id', async () => {
    const a = await createStore();
    const b = await createStore();
    await createShipment(a.store.id, a.connection.id, 'ship-1');
    await expect(createShipment(a.store.id, a.connection.id, 'ship-1')).rejects.toMatchObject({
      code: expect.stringMatching(/P2002|23505/),
    });
    // The same courier id in another store is a different shipment.
    await expect(createShipment(b.store.id, b.connection.id, 'ship-1')).resolves.toBeTruthy();
  });

  it('refuses a shipment whose connection belongs to another store', async () => {
    const a = await createStore();
    const b = await createStore();
    await expect(createShipment(a.store.id, b.connection.id)).rejects.toThrow();
  });

  it('allows several shipments for one order and refuses an order from another store', async () => {
    const a = await createStore();
    const b = await createStore();
    const order = await createOrder(a.store.id, 1);
    const foreignOrder = await createOrder(b.store.id, 2);
    const first = await createShipment(a.store.id, a.connection.id);
    const second = await createShipment(a.store.id, a.connection.id);
    for (const shipment of [first, second]) {
      await prisma.courierShipmentOrderLink.create({
        data: {
          storeId: a.store.id,
          shipmentId: shipment.id,
          orderId: order.id,
          action: 'LINKED',
          method: 'AUTO_EXACT',
        },
      });
      await prisma.courierShipment.update({ where: { id: shipment.id }, data: { linkedOrderId: order.id } });
    }
    expect(await prisma.courierShipment.count({ where: { storeId: a.store.id, linkedOrderId: order.id } })).toBe(2);

    await expect(
      prisma.courierShipmentOrderLink.create({
        data: {
          storeId: a.store.id,
          shipmentId: first.id,
          orderId: foreignOrder.id,
          action: 'LINKED',
          method: 'AUTO_EXACT',
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.courierShipment.update({ where: { id: first.id }, data: { linkedOrderId: foreignOrder.id } }),
    ).rejects.toThrow();
  });

  it('keeps a recreated shipment as the successor of the old one and not of itself', async () => {
    const a = await createStore();
    const old = await createShipment(a.store.id, a.connection.id);
    const recreated = await createShipment(a.store.id, a.connection.id);
    await prisma.courierShipment.update({ where: { id: old.id }, data: { successorShipmentId: recreated.id } });
    expect((await prisma.courierShipment.findUnique({ where: { id: old.id } }))?.successorShipmentId).toBe(recreated.id);
    await expect(
      prisma.courierShipment.update({ where: { id: old.id }, data: { successorShipmentId: old.id } }),
    ).rejects.toThrow();
  });

  describe('shipment event history', () => {
    const occurredAt = new Date('2026-12-02T09:00:00Z');

    async function addEvent(storeId: string, shipmentId: string) {
      return prisma.courierShipmentEvent.create({
        data: { storeId, shipmentId, occurredAt, rawType: 'SEND', rawState: '45', status: 'DELIVERED', source: 'WEBHOOK' },
      });
    }

    it('rejects updates', async () => {
      const a = await createStore();
      const shipment = await createShipment(a.store.id, a.connection.id);
      const event = await addEvent(a.store.id, shipment.id);
      await expect(
        prisma.courierShipmentEvent.update({ where: { id: event.id }, data: { status: 'RETURNED' } }),
      ).rejects.toThrow(/append-only/);
    });

    it('rejects deletes outside the privacy purge', async () => {
      const a = await createStore();
      const shipment = await createShipment(a.store.id, a.connection.id);
      const event = await addEvent(a.store.id, shipment.id);
      await expect(prisma.courierShipmentEvent.delete({ where: { id: event.id } })).rejects.toThrow(/append-only/);
      expect(await prisma.courierShipmentEvent.count({ where: { id: event.id } })).toBe(1);
    });

    it('ignores a replayed event instead of storing it twice', async () => {
      const a = await createStore();
      const shipment = await createShipment(a.store.id, a.connection.id);
      await addEvent(a.store.id, shipment.id);
      await expect(addEvent(a.store.id, shipment.id)).rejects.toMatchObject({ code: 'P2002' });
      expect(await prisma.courierShipmentEvent.count({ where: { shipmentId: shipment.id } })).toBe(1);
    });
  });

  describe('shipment link history', () => {
    it('rejects updates and deletes outside the privacy purge', async () => {
      const a = await createStore();
      const order = await createOrder(a.store.id, 1);
      const shipment = await createShipment(a.store.id, a.connection.id);
      const link = await prisma.courierShipmentOrderLink.create({
        data: { storeId: a.store.id, shipmentId: shipment.id, orderId: order.id, action: 'LINKED', method: 'AUTO_EXACT' },
      });
      await expect(
        prisma.courierShipmentOrderLink.update({ where: { id: link.id }, data: { reason: 'edited' } }),
      ).rejects.toThrow(/append-only/);
      await expect(prisma.courierShipmentOrderLink.delete({ where: { id: link.id } })).rejects.toThrow(/append-only/);
    });

    it('records a manual unlink as a new row with a person and no order', async () => {
      const a = await createStore();
      const order = await createOrder(a.store.id, 1);
      const shipment = await createShipment(a.store.id, a.connection.id);
      const actorUserId = randomUUID();
      await prisma.courierShipmentOrderLink.create({
        data: { storeId: a.store.id, shipmentId: shipment.id, orderId: order.id, action: 'LINKED', method: 'AUTO_EXACT' },
      });
      await prisma.courierShipmentOrderLink.create({
        data: { storeId: a.store.id, shipmentId: shipment.id, action: 'UNLINKED', method: 'MANUAL', actorUserId, reason: 'wrong order' },
      });
      const history = await prisma.courierShipmentOrderLink.findMany({
        where: { shipmentId: shipment.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(history.map((row) => row.action)).toEqual(['LINKED', 'UNLINKED']);
    });

    it('enforces what a link row may say', async () => {
      const a = await createStore();
      const order = await createOrder(a.store.id, 1);
      const shipment = await createShipment(a.store.id, a.connection.id);
      const base = { storeId: a.store.id, shipmentId: shipment.id };
      // LINKED needs an order, UNLINKED must not have one.
      await expect(
        prisma.courierShipmentOrderLink.create({ data: { ...base, action: 'LINKED', method: 'AUTO_EXACT' } }),
      ).rejects.toThrow();
      await expect(
        prisma.courierShipmentOrderLink.create({
          data: { ...base, orderId: order.id, action: 'UNLINKED', method: 'AUTO_EXACT' },
        }),
      ).rejects.toThrow();
      // A manual change names a person; an automatic one does not.
      await expect(
        prisma.courierShipmentOrderLink.create({
          data: { ...base, orderId: order.id, action: 'LINKED', method: 'MANUAL' },
        }),
      ).rejects.toThrow();
      await expect(
        prisma.courierShipmentOrderLink.create({
          data: { ...base, orderId: order.id, action: 'LINKED', method: 'AUTO_EXACT', actorUserId: randomUUID() },
        }),
      ).rejects.toThrow();
    });
  });

  it('has no Bosta-specific column in the generic tables', async () => {
    const rows = await prisma.$queryRaw<Array<{ table_name: string; column_name: string }>>`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name IN ('CourierConnection', 'CourierShipment', 'CourierShipmentEvent', 'CourierShipmentOrderLink')
        AND column_name ILIKE '%bosta%'`;
    expect(rows).toEqual([]);
  });

  it('keeps row-level security on for every courier table', async () => {
    const rows = await prisma.$queryRaw<Array<{ relname: string; relrowsecurity: boolean }>>`
      SELECT relname, relrowsecurity FROM pg_class
      WHERE relname IN ('CourierConnection', 'CourierShipment', 'CourierShipmentEvent', 'CourierShipmentOrderLink')`;
    expect(rows).toHaveLength(4);
    expect(rows.every((row) => row.relrowsecurity)).toBe(true);
  });
});
