import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { auditService } from '../../../src/modules/audit/audit.service.js';
import { disconnectAdvertisingProvider } from '../../../src/modules/integrations/provider-disconnect.service.js';
import { ShopifyPrivacyPurgeRepository } from '../../../src/modules/shopify/privacy/shopify-privacy-purge.repository.js';
import { ShopifyWebhookRepository } from '../../../src/modules/shopify/webhook/shopify-webhook.repository.js';

vi.mock('../../../src/lib/store-decision-cache.js', () => ({ invalidateStoreDecisionCaches: vi.fn() }));

// The data retention rules in docs/AUDIT_AND_RETENTION.md, one fixture store per lifecycle event.
const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];

afterEach(async () => {
  for (const id of storeIds.splice(0)) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.order.deleteMany({ where: { storeId: id } });
      await tx.adConnection.deleteMany({ where: { storeId: id } });
      await tx.shopifyConnection.deleteMany({ where: { storeId: id } });
      await tx.store.delete({ where: { id } }).catch(() => undefined);
    });
  }
});

async function fixture() {
  const key = randomUUID();
  const installedAt = new Date(Date.now() - 86_400_000);
  const store = await prisma.store.create({ data: { shopifyShopId: key, name: 'Retention', myshopifyDomain: `retention-${key}.myshopify.com`, currencyCode: 'USD', ianaTimezone: 'UTC' } });
  storeIds.push(store.id);
  const connection = await prisma.shopifyConnection.create({ data: { storeId: store.id, status: 'ACTIVE', accessTokenCiphertext: 'shopify-credential', scopes: ['read_orders'], apiVersion: '2026-07', installedAt } });
  await prisma.adConnection.create({ data: { storeId: store.id, provider: 'META', accessTokenCiphertext: 'meta-credential', scopes: ['ads_read'], apiVersion: 'v26.0' } });
  await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#1001', shopifyCreatedAt: installedAt, currencyCode: 'USD', currentTotalAmount: 125 } });
  await auditService.record({ storeId: store.id, action: 'brain.edited', summary: 'Edited the Brain section goals' });
  return { storeId: store.id, connectionId: connection.id };
}

const counts = async (storeId: string) => ({
  orders: await prisma.order.count({ where: { storeId } }),
  audit: await prisma.auditEntry.count({ where: { storeId } }),
});

describeDatabase('what is kept and what is deleted (AHM-228, docs/AUDIT_AND_RETENTION.md)', () => {
  it('disconnecting an ad platform erases its credentials and keeps order history and the audit trail', async () => {
    const { storeId } = await fixture();
    await disconnectAdvertisingProvider(storeId, 'META');
    expect(await prisma.adConnection.findUnique({ where: { storeId_provider: { storeId, provider: 'META' } } })).toMatchObject({ status: 'DISCONNECTED', accessTokenCiphertext: '', scopes: [] });
    expect(await counts(storeId)).toEqual({ orders: 1, audit: 1 });
  });

  it('uninstalling the app erases the Shopify credentials and keeps order history and the audit trail', async () => {
    const { storeId, connectionId } = await fixture();
    expect(await new ShopifyWebhookRepository().markConnectionUninstalled(connectionId, new Date())).toBe(true);
    expect(await prisma.shopifyConnection.findUnique({ where: { id: connectionId } })).toMatchObject({ status: 'UNINSTALLED', accessTokenCiphertext: '', scopes: [] });
    expect(await counts(storeId)).toEqual({ orders: 1, audit: 1 });
    // A repeated uninstall is a no-op on the data and does not write a second audit entry for the same delivery.
    const entry = { storeId, action: 'connection.uninstalled' as const, idempotencyKey: 'uninstalled:delivery-1' };
    expect(await auditService.record(entry)).toBe(true);
    expect(await auditService.record(entry)).toBe(false);
    expect((await counts(storeId)).audit).toBe(2);
  });

  it('shop/redact deletes the store, its orders and its audit trail, and only that store’s', async () => {
    const gone = await fixture();
    const kept = await fixture();
    const delivery = await prisma.webhookDelivery.create({ data: { provider: 'SHOPIFY', topic: 'shop/redact', externalDeliveryId: `redact-${randomUUID()}`, shopifyConnectionId: gone.connectionId, status: 'PROCESSING', payload: {} } });
    expect(await new ShopifyPrivacyPurgeRepository().purgeStore(gone.storeId, delivery.id)).toBe(true);
    expect(await prisma.store.findUnique({ where: { id: gone.storeId } })).toBeNull();
    expect(await counts(gone.storeId)).toEqual({ orders: 0, audit: 0 });
    expect(await counts(kept.storeId)).toEqual({ orders: 1, audit: 1 });
  });
});
