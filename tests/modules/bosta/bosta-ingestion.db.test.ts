import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { BostaConnectionService } from '../../../src/modules/bosta/connection/bosta-connection.service.js';
import { BostaWebhookService } from '../../../src/modules/bosta/webhook/bosta-webhook.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const connections = new BostaConnectionService(
  undefined,
  { isEnabled: async () => true } as never,
  { validateKey: async () => undefined } as never,
  { onConnected: async () => undefined, onDisconnected: async () => undefined } as never,
);
const webhooks = new BostaWebhookService();

async function connectedStore() {
  const unique = randomUUID();
  const store = await prisma.store.create({
    data: {
      shopifyShopId: `gid://shopify/Shop/${unique}`,
      name: 'Bosta ingestion test',
      myshopifyDomain: `bosta-${unique}.myshopify.com`,
      currencyCode: 'EGP',
      ianaTimezone: 'Africa/Cairo',
    },
  });
  storeIds.push(store.id);
  const { webhook } = await connections.connect(store.id, `key-${unique}`);
  const token = webhook.url.split('/').pop()!;
  return { store, token, secret: webhook.headerValue! };
}

const at = (minutes: number) => 1_700_000_000_000 + minutes * 60_000;
const body = (state: number, minutes: number, extra: Record<string, unknown> = {}) => ({
  _id: 'ship-1',
  trackingNumber: 123456,
  state,
  type: 'SEND',
  timeStamp: at(minutes),
  businessReference: '#1001',
  ...extra,
});

async function purge(storeId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
    const connectionIds = (await tx.courierConnection.findMany({ where: { storeId }, select: { id: true } })).map((c) => c.id);
    await tx.webhookDelivery.deleteMany({ where: { courierConnectionId: { in: connectionIds } } });
    await tx.courierShipmentEvent.deleteMany({ where: { storeId } });
    await tx.courierShipment.deleteMany({ where: { storeId } });
    await tx.courierConnection.deleteMany({ where: { storeId } });
    await tx.store.delete({ where: { id: storeId } });
  });
}

afterEach(async () => {
  for (const id of storeIds.splice(0)) await purge(id);
});

describeDatabase('Bosta webhook ingestion (AHM-206)', () => {
  it('creates the shipment and one history event from a status change', async () => {
    const { store, token, secret } = await connectedStore();
    const result = await webhooks.receive({ token, secret, body: body(45, 10, { cod: 450 }) });
    expect(result).toMatchObject({ accepted: true, duplicate: false });

    const shipment = await prisma.courierShipment.findFirstOrThrow({ where: { storeId: store.id } });
    expect(shipment).toMatchObject({
      providerShipmentId: 'ship-1',
      trackingNumber: '123456',
      merchantReference: '#1001',
      kind: 'FORWARD',
      status: 'DELIVERED',
      rawState: '45',
    });
    expect(Number(shipment.codAmount)).toBe(450);
    expect(await prisma.courierShipmentEvent.count({ where: { storeId: store.id } })).toBe(1);
    const connection = await prisma.courierConnection.findFirstOrThrow({ where: { storeId: store.id } });
    expect(connection.lastSyncStatus).toBe('SUCCEEDED');
  });

  it('adds nothing when the same notification is replayed (SHP-09)', async () => {
    const { store, token, secret } = await connectedStore();
    await webhooks.receive({ token, secret, body: body(41, 5) });
    const replay = await webhooks.receive({ token, secret, body: body(41, 5) });
    expect(replay.duplicate).toBe(true);
    expect(await prisma.courierShipmentEvent.count({ where: { storeId: store.id } })).toBe(1);
    expect(await prisma.webhookDelivery.count({ where: { courierConnection: { storeId: store.id } } })).toBe(1);
  });

  it('keeps the latest status when notifications arrive out of order (SHP-11)', async () => {
    const { store, token, secret } = await connectedStore();
    await webhooks.receive({ token, secret, body: body(45, 30) });
    await webhooks.receive({ token, secret, body: body(41, 20) });
    await webhooks.receive({ token, secret, body: body(24, 10) });

    const shipment = await prisma.courierShipment.findFirstOrThrow({ where: { storeId: store.id } });
    expect(shipment.status).toBe('DELIVERED');
    expect(shipment.rawState).toBe('45');
    // The older ones are history, in order of when they happened.
    const events = await prisma.courierShipmentEvent.findMany({
      where: { storeId: store.id },
      orderBy: { occurredAt: 'asc' },
    });
    expect(events.map((e) => e.rawState)).toEqual(['24', '41', '45']);
  });

  it('keeps the status on the archive marker and records the exception reason', async () => {
    const { store, token, secret } = await connectedStore();
    await webhooks.receive({ token, secret, body: body(47, 10, { exceptionReason: 'Customer postponed', exceptionCode: 12 }) });
    await webhooks.receive({ token, secret, body: body(104, 20) });
    const shipment = await prisma.courierShipment.findFirstOrThrow({ where: { storeId: store.id } });
    expect(shipment.status).toBe('EXCEPTION');
    const exception = await prisma.courierShipmentEvent.findFirstOrThrow({ where: { storeId: store.id, rawState: '47' } });
    expect(exception.evidence).toMatchObject({ exceptionReason: 'Customer postponed' });
  });

  it('stays unknown for a state it cannot read, and stores no receiver details', async () => {
    const { store, token, secret } = await connectedStore();
    await webhooks.receive({
      token,
      secret,
      body: body(999, 10, { receiver: { fullName: 'Jane Doe', phone: '+20100000000' } }),
    });
    const shipment = await prisma.courierShipment.findFirstOrThrow({ where: { storeId: store.id } });
    expect(shipment.status).toBe('UNKNOWN');
    const delivery = await prisma.webhookDelivery.findFirstOrThrow({ where: { courierConnection: { storeId: store.id } } });
    expect(JSON.stringify([shipment.raw, delivery.payload])).not.toMatch(/Jane|\+2010/);
  });

  it('isolates stores: the same Bosta id in two stores is two shipments, and a token reaches only its store', async () => {
    const a = await connectedStore();
    const b = await connectedStore();
    await webhooks.receive({ token: a.token, secret: a.secret, body: body(45, 10) });
    await webhooks.receive({ token: b.token, secret: b.secret, body: body(41, 10) });
    expect((await prisma.courierShipment.findFirstOrThrow({ where: { storeId: a.store.id } })).status).toBe('DELIVERED');
    expect((await prisma.courierShipment.findFirstOrThrow({ where: { storeId: b.store.id } })).status).toBe('OUT_FOR_DELIVERY');
    // Store A's secret does not open store B's URL.
    await expect(webhooks.receive({ token: b.token, secret: a.secret, body: body(45, 20) })).rejects.toMatchObject({ statusCode: 401 });
  });

  it('stops accepting after disconnect and keeps the history; reconnect issues a new URL', async () => {
    const { store, token, secret } = await connectedStore();
    await webhooks.receive({ token, secret, body: body(45, 10) });
    await connections.disconnect(store.id);

    await expect(webhooks.receive({ token, secret, body: body(46, 20) })).rejects.toMatchObject({ statusCode: 404 });
    const connection = await prisma.courierConnection.findFirstOrThrow({ where: { storeId: store.id } });
    expect(connection).toMatchObject({ status: 'DISCONNECTED', credentialCiphertext: '', webhookToken: null, webhookSecretCiphertext: null });
    expect(await prisma.courierShipment.count({ where: { storeId: store.id } })).toBe(1);

    const reconnected = await connections.connect(store.id, 'another-key-123456');
    expect(reconnected.webhook.url.endsWith(token)).toBe(false);
    expect(await prisma.courierConnection.count({ where: { storeId: store.id } })).toBe(1);
  });

  it('rotating the webhook invalidates the old URL', async () => {
    const { store, token, secret } = await connectedStore();
    const rotated = await connections.rotateWebhook(store.id);
    await expect(webhooks.receive({ token, secret, body: body(45, 10) })).rejects.toMatchObject({ statusCode: 404 });
    const newToken = rotated.webhook.url.split('/').pop()!;
    await expect(
      webhooks.receive({ token: newToken, secret: rotated.webhook.headerValue, body: body(45, 10) }),
    ).resolves.toMatchObject({ accepted: true });
  });

  it('retries a stored delivery that failed to apply', async () => {
    const { store, token, secret } = await connectedStore();
    await webhooks.receive({ token, secret, body: body(45, 10) });
    const delivery = await prisma.webhookDelivery.findFirstOrThrow({ where: { courierConnection: { storeId: store.id } } });
    expect(delivery.status).toBe('PROCESSED');
    // Simulate a failure after storing: put it back as failed and due now.
    await prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: { status: 'FAILED', attempts: 1, nextAttemptAt: new Date(Date.now() - 1000) },
    });
    const result = await webhooks.processDue();
    expect(result.processed).toBeGreaterThanOrEqual(1);
    // Replaying the same change is idempotent: still one history event.
    expect(await prisma.courierShipmentEvent.count({ where: { storeId: store.id } })).toBe(1);
    expect((await prisma.webhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).status).toBe('PROCESSED');
  });
});
