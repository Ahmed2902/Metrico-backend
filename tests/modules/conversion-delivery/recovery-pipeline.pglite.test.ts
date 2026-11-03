import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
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
import { recoveryReconciliation } from '../../../src/modules/conversion-delivery/recovery-reconciliation.js';
import { env } from '../../../src/config/env.js';
const originalPreview = env.CONVERSION_RECOVERY_PREVIEW_ENABLED;
const originalStores = env.CONVERSION_RECOVERY_STORE_IDS;
afterEach(() => {
  env.CONVERSION_RECOVERY_PREVIEW_ENABLED = originalPreview;
  env.CONVERSION_RECOVERY_STORE_IDS = originalStores;
});
const db = new PGlite();
beforeAll(async () => {
  await db.exec(demoSchema);
  holder.client = new PrismaClient({ adapter: demoAdapter(db) });
}, 30_000);
afterAll(async () => {
  await holder.client?.$disconnect();
  await db.close();
});

describe('hidden fixed-cohort recovery reconciliation', () => {
  function enable(storeId: string) {
    env.CONVERSION_RECOVERY_PREVIEW_ENABLED = true;
    env.CONVERSION_RECOVERY_STORE_IDS = [storeId];
  }
  it('reconciles the same store/order cohort across destinations without confusing records with orders', async () => {
    const f = await fixture();
    enable(f.store.id);
    const otherDestination = await holder.client.conversionDestination.create({
      data: {
        storeId: f.store.id,
        provider: 'META',
        externalId: randomUUID(),
        status: 'DISABLED',
      },
    });
    const base = {
      storeId: f.store.id,
      destinationId: f.destination.id,
      provider: 'META' as const,
      sourceOrderId: f.order.id,
      sourceGenerationAt: f.connection.installedAt,
      eventName: 'PURCHASE',
      eventAt: f.now,
    };
    await holder.client.conversionDelivery.createMany({
      data: [
        {
          ...base,
          eventKey: randomUUID(),
          status: 'DELIVERED',
          deliveredAt: new Date(+f.now + 60_000),
          matchCoverage: {
            email: true,
            clickId: true,
            browserId: false,
            secret: 'never-return-this',
          },
        },
        {
          ...base,
          destinationId: otherDestination.id,
          eventKey: randomUUID(),
          status: 'RETRY',
          reasonCode: 'CONNECTION_REAUTH_REQUIRED',
          matchCoverage: { email: 'never-return-this' },
        },
        { ...base, eventName: 'ADD_TO_CART', eventKey: randomUUID(), status: 'DELIVERED' },
      ],
    });
    const unlinked = await holder.client.order.create({
      data: {
        ...f.order,
        id: randomUUID(),
        shopifyOrderId: randomUUID(),
        recoveryEventId: null,
      },
    });
    const report = await recoveryReconciliation(f.store.id, {}, new Date(+f.now + 120_000));
    expect(report.cohort).toMatchObject({
      importedOrders: 2,
      commerceRulesEligible: 2,
      recordedCartLinks: 1,
      truncated: false,
    });
    expect(report.channels[0]).toMatchObject({
      ordersWithQueueRecord: 1,
      ordersWithoutQueueRecord: 1,
      ordersWithAcceptedRequest: 1,
      deliveryRecords: { total: 2, retrying: 1, accepted: 1 },
      reasons: { CONNECTION_REAUTH_REQUIRED: 1 },
      acceptanceDelay: { measuredRecords: 1, averageSeconds: 60 },
      matchingFieldCoverage: { denominatorPreparedRecords: 2, email: 1, clickId: 1, browserId: 0 },
      platformMatch: 'NOT_VERIFIED',
      attribution: 'NOT_VERIFIED',
    });
    expect(JSON.stringify(report)).not.toContain('never-return');
    expect(JSON.stringify(report)).not.toContain(unlinked.id);
    expect(JSON.stringify(report)).not.toContain(f.event!.id);
  });
  it('isolates time, tenant, test, generation and event boundaries; preserves shadow/rejection reasons', async () => {
    const f = await fixture();
    await fixture(); // An unrelated tenant must not change this cohort.
    enable(f.store.id);
    const to = new Date(+f.now + 1000),
      from = new Date(+f.now - 1000);
    const base = {
      storeId: f.store.id,
      destinationId: f.destination.id,
      provider: 'META' as const,
      sourceOrderId: f.order.id,
      sourceGenerationAt: f.connection.installedAt,
      eventName: 'PURCHASE',
      eventAt: f.now,
    };
    await holder.client.conversionDelivery.createMany({
      data: [
        { ...base, eventKey: randomUUID(), status: 'SKIPPED', reasonCode: 'SHADOW_MODE' },
        { ...base, eventKey: randomUUID(), eventName: 'PAGE_VIEW', status: 'DELIVERED' },
      ],
    });
    for (const changes of [
      { isTest: true },
      { processedAt: to },
      { processedAt: new Date(+from - 1) },
      { processedAt: new Date(+f.connection.installedAt - 1) },
    ]) {
      const order = await holder.client.order.create({
        data: { ...f.order, ...changes, id: randomUUID(), shopifyOrderId: randomUUID() },
      });
      await holder.client.conversionDelivery.create({
        data: { ...base, sourceOrderId: order.id, eventKey: randomUUID(), status: 'DELIVERED' },
      });
    }
    const atFrom = await holder.client.order.create({
      data: {
        ...f.order,
        id: randomUUID(),
        shopifyOrderId: randomUUID(),
        processedAt: null,
        shopifyCreatedAt: from,
      },
    });
    await holder.client.conversionDelivery.create({
      data: {
        ...base,
        sourceOrderId: atFrom.id,
        eventKey: randomUUID(),
        status: 'DELIVERED',
        sourceGenerationAt: new Date(+f.connection.installedAt - 1),
      },
    });
    const report = await recoveryReconciliation(
      f.store.id,
      { from: from.toISOString(), to: to.toISOString() },
      to,
    );
    expect(report.cohort.importedOrders).toBe(2);
    expect(report.channels[0]).toMatchObject({
      ordersWithQueueRecord: 1,
      ordersWithoutQueueRecord: 1,
      ordersWithAcceptedRequest: 0,
      deliveryRecords: { total: 1, shadow: 1, skipped: 0, accepted: 0 },
      reasons: { SHADOW_MODE: 1 },
    });
    await holder.client.shopifyConnection.update({
      where: { storeId: f.store.id },
      data: { status: 'DISCONNECTED' },
    });
    const disconnected = await recoveryReconciliation(f.store.id, {}, to);
    expect(disconnected).toMatchObject({ connected: false, cohort: { importedOrders: 0 } });
  });
  it('labels bounded cohorts as samples and never infers consent from commerce eligibility', async () => {
    const f = await fixture({ noEvent: true });
    enable(f.store.id);
    const baseOrder = { ...f.order };
    await holder.client.order.createMany({
      data: Array.from({ length: 501 }, (_, i) => ({
        ...baseOrder,
        id: randomUUID(),
        shopifyOrderId: randomUUID(),
        cancelledAt: i === 500 ? f.now : null,
        shopifyCreatedAt: new Date(+f.now + i + 1),
      })),
    });
    const report = await recoveryReconciliation(f.store.id, {}, new Date(+f.now + 10_000));
    expect(report.cohort).toMatchObject({
      importedOrders: 500,
      commerceRulesEligible: 499,
      commerceExclusions: { ORDER_CANCELLED: 1 },
      truncated: true,
      recordedCartLinks: 0,
    });
    expect(report.channels[0]).toMatchObject({
      ordersWithQueueRecord: 0,
      ordersWithoutQueueRecord: 500,
    });
  });
  it('counts every queue state, sanitizes unexpected reasons and ignores invalid delay/coverage values', async () => {
    const f = await fixture();
    enable(f.store.id);
    for (const status of [
      'PENDING',
      'PROCESSING',
      'RETRY',
      'DELIVERED',
      'DEAD',
      'SKIPPED',
    ] as const) {
      const order = await holder.client.order.create({
        data: { ...f.order, id: randomUUID(), shopifyOrderId: randomUUID() },
      });
      await holder.client.conversionDelivery.create({
        data: {
          storeId: f.store.id,
          destinationId: f.destination.id,
          provider: 'META',
          sourceOrderId: order.id,
          sourceGenerationAt: f.connection.installedAt,
          eventName: 'PURCHASE',
          eventAt: f.now,
          eventKey: randomUUID(),
          status,
          deliveredAt: status === 'DELIVERED' ? new Date(+f.now - 1) : null,
          reasonCode: status === 'SKIPPED' ? 'never-return@example.test' : null,
          matchCoverage: { clickId: 'true', phone: false },
        },
      });
    }
    await holder.client.conversionDelivery.create({
      data: {
        storeId: f.store.id,
        destinationId: f.destination.id,
        provider: 'META',
        sourceOrderId: f.order.id,
        sourceGenerationAt: f.connection.installedAt,
        eventName: 'PURCHASE',
        eventAt: f.now,
        eventKey: randomUUID(),
        isTestDelivery: true,
        status: 'DELIVERED',
      },
    });
    const report = await recoveryReconciliation(f.store.id, {}, new Date(+f.now + 1000));
    expect(report.cohort.importedOrders).toBe(7);
    expect(report.channels[0]).toMatchObject({
      ordersWithQueueRecord: 6,
      ordersWithoutQueueRecord: 1,
      ordersWithAcceptedRequest: 1,
      deliveryRecords: {
        total: 6,
        pending: 1,
        processing: 1,
        retrying: 1,
        accepted: 1,
        terminal: 1,
        skipped: 1,
        shadow: 0,
      },
      reasons: { OTHER: 1 },
      acceptanceDelay: { measuredRecords: 0, averageSeconds: null },
      matchingFieldCoverage: { denominatorPreparedRecords: 6, clickId: 0, phone: 0 },
    });
    expect(JSON.stringify(report)).not.toContain('never-return');
  });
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
