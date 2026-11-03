import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '../../../src/generated/prisma/client.js';
import { demoSchema } from '../../../src/generated/demo-schema.js';
import { demoAdapter } from '../../../src/modules/demo/pglite-adapter.js';
import type { BillingService } from '../../../src/modules/billing/billing.service.js';
const holder = vi.hoisted(() => ({ client: null as unknown as PrismaClient }));
vi.mock('../../../src/lib/prisma.js', () => ({
  prisma: new Proxy(
    {},
    {
      get(_target, key) {
        const value = Reflect.get(holder.client, key);
        return typeof value === 'function' ? value.bind(holder.client) : value;
      },
    },
  ),
}));
import { ConversionDeliveryRepository } from '../../../src/modules/conversion-delivery/conversion-delivery.repository.js';
import { ConversionDeliveryService } from '../../../src/modules/conversion-delivery/conversion-delivery.service.js';
import { encryptSecret } from '../../../src/modules/integrations/integration.utils.js';
const db = new PGlite();
beforeAll(async () => {
  await db.exec(demoSchema);
  holder.client = new PrismaClient({ adapter: demoAdapter(db) });
}, 30_000);
afterAll(async () => {
  await holder.client?.$disconnect();
  await db.close();
});
async function fixture(
  options: { noEvent?: boolean; denied?: boolean; shadow?: boolean; organic?: boolean } = {},
) {
  const now = new Date(),
    visitor = randomUUID();
  const store = await holder.client.store.create({
    data: {
      shopifyShopId: randomUUID(),
      myshopifyDomain: `${randomUUID()}.myshopify.com`,
      name: 'Isolated recovery test',
      currencyCode: 'USD',
      ianaTimezone: 'UTC',
    },
  });
  const connection = await holder.client.shopifyConnection.create({
    data: {
      storeId: store.id,
      status: 'ACTIVE',
      apiVersion: '2026-07',
      scopes: ['read_orders', 'read_customer_events'],
      accessTokenCiphertext: 'test',
      installedAt: new Date(now.getTime() - 86400_000),
    },
  });
  const event = options.noEvent
    ? null
    : await holder.client.storefrontEvent.create({
        data: {
          storeId: store.id,
          eventId: randomUUID(),
          eventName: 'PAGE_VIEW',
          eventAt: new Date(now.getTime() - 60_000),
          sessionId: visitor,
          anonymousVisitorId: visitor,
          consentState: options.denied ? 'DENIED' : 'GRANTED',
          adSharingAllowed: !options.denied,
          utmSource: options.organic ? 'email' : 'meta',
          utmMedium: options.organic ? 'email' : 'paid_social',
          metaClickId: options.organic ? null : 'observed-ad-click',
          browserMatchCiphertext: encryptSecret(
            JSON.stringify({
              userAgent: 'Test Browser',
              clientIp: '203.0.113.1',
              clientIpSource: 'COLLECTOR',
            }),
          ),
          browserMatchExpiresAt: new Date(now.getTime() + 86400_000),
          retentionExpiresAt: new Date(now.getTime() + 86400_000),
        },
      });
  const order = await holder.client.order.create({
    data: {
      storeId: store.id,
      shopifyOrderId: `gid://shopify/Order/${Date.now()}${Math.floor(Math.random() * 10000)}`,
      name: '#test',
      sourceName: 'web',
      shopifyCreatedAt: now,
      processedAt: now,
      currencyCode: 'USD',
      currentTotalAmount: '25',
      recoveryEventId: event?.id,
      purchaseFacts: {
        version: 1,
        policy: 'COMPLETED_SHOPIFY_CHECKOUT_V1',
        eventAt: now.toISOString(),
        value: '25',
        currencyCode: 'USD',
        items: [],
        truncated: false,
      },
    },
  });
  const destination = await holder.client.conversionDestination.create({
    data: {
      storeId: store.id,
      provider: 'META',
      externalId: randomUUID(),
      status: 'ACTIVE',
      accessTokenCiphertext: 'test',
      configJson: { deliveryMode: options.shadow ? 'SHADOW' : 'LIVE' },
    },
  });
  const repo = new ConversionDeliveryRepository();
  const service = new ConversionDeliveryService(repo, () => now, {
    requireAdProviderReadOnly: vi.fn().mockResolvedValue(undefined),
  } as unknown as BillingService);
  return { now, store, connection, event, order, destination, repo, service };
}
describe('purchase recovery with real isolated PostgreSQL queries', () => {
  it('queues one logical purchase from an earlier linked event without a final browser purchase or session row', async () => {
    const f = await fixture();
    expect(
      await holder.client.storefrontEvent.count({
        where: { storeId: f.store.id, eventName: 'CHECKOUT_COMPLETED' },
      }),
    ).toBe(0);
    expect(await holder.client.storefrontSession.count({ where: { storeId: f.store.id } })).toBe(0);
    expect(await f.repo.findPurchaseCandidates(1, f.order.id, false, f.store.id)).toMatchObject([
      { sourceEventId: f.event!.id, routing: { eligibleProviders: ['META'] } },
    ]);
    await f.service.enqueuePurchases();
    await f.service.enqueuePurchases();
    const rows = await holder.client.conversionDelivery.findMany({
      where: { storeId: f.store.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'PENDING',
      sourceOrderId: f.order.id,
      value: expect.anything(),
    });
    expect(rows[0]!.value!.toString()).toBe('25');
  });
  it.each([{ noEvent: true }, { denied: true }])(
    'never treats an order as consent: %j',
    async (options) => {
      const f = await fixture(options);
      expect(await f.repo.findPurchaseCandidates(1, f.order.id, false, f.store.id)).toEqual([]);
      await f.service.enqueuePurchases();
      expect(await holder.client.conversionDelivery.count({ where: { storeId: f.store.id } })).toBe(
        0,
      );
    },
  );
  it('honors a withdrawal after an earlier paid visit', async () => {
    const f = await fixture();
    await holder.client.storefrontConsentWithdrawal.create({
      data: {
        storeId: f.store.id,
        scopeKey: `session:${f.event!.sessionId}`,
        revokedBefore: f.now,
        retentionExpiresAt: new Date(f.now.getTime() + 86400_000),
      },
    });
    expect(await f.repo.findPurchaseCandidates(1, f.order.id, false, f.store.id)).toEqual([]);
  });
  it('does not route an organic purchase to paid channels', async () => {
    const f = await fixture({ organic: true });
    await f.service.enqueuePurchases();
    expect(await holder.client.conversionDelivery.count({ where: { storeId: f.store.id } })).toBe(
      0,
    );
  });
  it('fails closed for foreign store and stale installation evidence', async () => {
    const f = await fixture();
    expect(await f.repo.findPurchaseCandidates(1, f.order.id, false, randomUUID())).toEqual([]);
    await holder.client.shopifyConnection.update({
      where: { id: f.connection.id },
      data: { installedAt: new Date(f.now.getTime() + 1000) },
    });
    expect(await f.repo.findPurchaseCandidates(1, f.order.id, false, f.store.id)).toEqual([]);
  });
  it('keeps shadow candidates out of live sends and retains the same dedupe boundary', async () => {
    const f = await fixture({ shadow: true });
    await f.service.enqueuePurchases();
    await f.service.enqueuePurchases();
    const rows = await holder.client.conversionDelivery.findMany({
      where: { storeId: f.store.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'SKIPPED',
      reasonCode: 'SHADOW_MODE',
      deliveredAt: null,
    });
  });
});
