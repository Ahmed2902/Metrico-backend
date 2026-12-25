import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { VatSwitchRepository } from '../../../src/modules/costs/vat-switch.repository.js';
import { VatSwitchService } from '../../../src/modules/costs/vat-switch.service.js';
import { FeatureFlagRepository } from '../../../src/modules/feature-flags/feature-flags.repository.js';
import { lineRuleOf } from '../../../src/modules/feature-flags/index.js';
import { ShopifyOrderRepository } from '../../../src/modules/shopify/order/shopify-order.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];

async function store(over: { status?: 'ACTIVE' | 'UNINSTALLED'; flags?: Array<{ key: string; enabled: boolean }>; read?: Date } = {}) {
  const unique = randomUUID();
  const { id } = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'VAT', myshopifyDomain: `vat-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(id);
  const connection = await prisma.shopifyConnection.create({ data: { storeId: id, status: over.status ?? 'ACTIVE', accessTokenCiphertext: 'x', scopes: [], apiVersion: '2026-07' } as never });
  await prisma.syncRun.create({ data: { provider: 'SHOPIFY', shopifyConnectionId: connection.id, resourceType: 'OrdersRefunds', mode: 'BACKFILL', apiVersion: '2026-07', status: 'SUCCEEDED', createdAt: over.read ?? new Date() } });
  for (const flag of over.flags ?? []) await prisma.storeFeatureFlag.create({ data: { storeId: id, ...flag } });
  return id;
}
const order = (storeId: string, taxesIncluded: boolean | null, tax: number) =>
  prisma.order.create({ data: { storeId, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#1', shopifyCreatedAt: new Date(Date.now() - 86_400_000), currencyCode: 'EGP', currentTotalAmount: 114, currentTotalTaxAmount: tax, taxesIncluded } as never });

afterAll(async () => {
  await prisma.syncRun.deleteMany({ where: { shopifyConnection: { is: { storeId: { in: storeIds } } } } });
  await prisma.order.deleteMany({ where: { storeId: { in: storeIds } } });
  await prisma.shopifyConnection.deleteMany({ where: { storeId: { in: storeIds } } });
  await prisma.store.deleteMany({ where: { id: { in: storeIds } } });
});

describeDatabase('the automatic VAT rule with a real database (AHM-326)', () => {
  it('leaves out stores that are disconnected or already decided, on or off', async () => {
    const open = await store();
    const halfway = await store({ flags: [{ key: 'order-discount-net', enabled: true }] });
    const others = [
      await store({ status: 'UNINSTALLED' }),
      await store({ flags: [{ key: 'sales-without-tax', enabled: false }] }),
      await store({ flags: [{ key: 'sales-without-tax', enabled: true }] }),
      await store({ flags: [{ key: 'order-discount-net', enabled: false }] }),
    ];
    const found = await new VatSwitchRepository().undecided();
    expect(found).toEqual(expect.arrayContaining([open, halfway]));
    expect(found.filter((id) => others.includes(id))).toEqual([]);
  });

  it('switches both rules on together with their audit, once, also when two passes meet', async () => {
    const id = await store();
    const flags = new FeatureFlagRepository();
    const answers = await Promise.all([flags.startSalesWithoutTax(id), flags.startSalesWithoutTax(id)]);
    expect(answers.sort()).toEqual([false, true]);
    expect(await lineRuleOf(id)).toEqual({ discountNet: true, withoutTax: true });
    expect(await prisma.storeFeatureFlagAudit.findMany({ where: { storeId: id }, select: { key: true, previous: true, next: true, actorUserId: true }, orderBy: { key: 'asc' } })).toEqual([
      { key: 'order-discount-net', previous: null, next: true, actorUserId: null },
      { key: 'sales-without-tax', previous: null, next: true, actorUserId: null },
    ]);
    const off = await store({ flags: [{ key: 'order-discount-net', enabled: false }] });
    expect(await flags.startSalesWithoutTax(off)).toBe(false);
    expect(await lineRuleOf(off)).toEqual({ discountNet: false, withoutTax: false });
  });

  it('a store without VAT is moved at once; one whose orders do not say reads its history again and keeps its numbers', async () => {
    const shopify = { startOrderHistoryBackfill: vi.fn(async () => ({}) as never) };
    const service = new VatSwitchService(undefined, undefined, undefined, shopify);
    const none = await store();
    await order(none, false, 0);
    expect(await service.process(none)).toBe('ON');
    const old = await store({ read: new Date('2026-11-01T00:00:00Z') });
    await order(old, null, 14);
    expect(await service.process(old)).toBe('READING');
    expect(shopify.startOrderHistoryBackfill).toHaveBeenCalledWith(old);
    expect(await lineRuleOf(old)).toEqual({ discountNet: false, withoutTax: false });
  });

  it('an order history that was read wakes the job a minute later', async () => {
    await prisma.$executeRaw`DELETE FROM "WorkerSignal" WHERE name = 'vatSwitch'`;
    await new ShopifyOrderRepository().announceHistoryRead();
    const [signal] = await prisma.$queryRaw<Array<{ seconds: number }>>`SELECT EXTRACT(EPOCH FROM ("dueAt" - (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')))::float8 AS seconds FROM "WorkerSignal" WHERE name = 'vatSwitch'`;
    expect(signal!.seconds).toBeGreaterThan(30);
    expect(signal!.seconds).toBeLessThanOrEqual(60);
  });
});
