import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { profitAndLossService } from '../../../src/modules/business-performance/index.js';
import { ReportService } from '../../../src/modules/reports/report.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = new Date('2026-03-10T10:00:00Z');

async function purge(storeId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
    await tx.reportSnapshot.deleteMany({ where: { storeId } });
    await tx.costItem.deleteMany({ where: { storeId } });
    await tx.shopifyConnection.deleteMany({ where: { storeId } });
    await tx.order.deleteMany({ where: { storeId } });
    await tx.store.delete({ where: { id: storeId } });
  });
}
afterEach(async () => {
  for (const id of storeIds.splice(0)) await purge(id);
});

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Reports', myshopifyDomain: `rp-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  await prisma.shopifyConnection.create({ data: { storeId: store.id, status: 'ACTIVE', accessTokenCiphertext: 'x', scopes: [], apiVersion: '2026-01', lastSyncedAt: new Date() } as never });
  await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#1', shopifyCreatedAt: new Date('2026-03-03T10:00:00Z'), currencyCode: 'EGP', currentTotalAmount: 500, displayFulfillmentStatus: 'FULFILLED', displayFinancialStatus: 'PAID' } as never });
  return store.id;
}
const request = { type: 'MONEY_SUMMARY', from: '2026-03-02', to: '2026-03-08' };

describeDatabase('report snapshots with a real database (AHM-215)', () => {
  it('numbers do not change after a cost change; a correction is a new version and both stay readable', async () => {
    const storeId = await setup();
    const service = new ReportService(undefined, () => NOW);
    const first = await service.create(storeId, null, request);
    expect(first).toMatchObject({ version: 1, supersedesId: null });
    const before = JSON.stringify((await service.get(storeId, first.id)).content);

    await prisma.costItem.create({ data: { storeId, itemKey: randomUUID(), version: 1, name: 'Packaging', category: 'OPERATIONS', basis: 'PER_ORDER', amount: 99, currencyCode: 'EGP', effectiveFrom: new Date('2026-01-01') } as never });
    const reread = await service.get(storeId, first.id);
    expect(JSON.stringify(reread.content)).toBe(before);
    expect(reread.isLatest).toBe(true);

    const corrected = await service.correct(storeId, null, first.id, 'Packaging cost was added');
    expect(corrected).toMatchObject({ version: 2, supersedesId: first.id, correctionReason: 'Packaging cost was added' });
    // The correction records that a cost row now exists that did not when the first one was made.
    expect((corrected.versionsInForce as { costs: { customCostItems: { rows: number } } }).costs.customCostItems.rows).toBe(1);
    expect((first.versionsInForce as { costs: { customCostItems: { rows: number } } }).costs.customCostItems.rows).toBe(0);

    const old = await service.get(storeId, first.id);
    expect(old.isLatest).toBe(false);
    expect(old.versions.map((v) => v.version)).toEqual([1, 2]);
    expect((await service.list(storeId, { includeSuperseded: false, limit: 10 })).items.map((i) => i.version)).toEqual([2]);
    expect((await service.list(storeId, { includeSuperseded: true, limit: 10 })).items).toHaveLength(2);
  });

  it('a monthly profit and loss is the answer of the page, kept as it was', async () => {
    const storeId = await setup();
    const service = new ReportService(undefined, () => new Date('2026-04-02T10:00:00Z'));
    const page = JSON.parse(JSON.stringify(await profitAndLossService.read(storeId, { month: '2026-03' })));
    const report = await service.create(storeId, null, { type: 'PROFIT_AND_LOSS', from: '2026-03-01', to: '2026-03-31' });
    expect(page.lines.length).toBeGreaterThan(5);
    expect((report.content as { profitAndLoss: unknown }).profitAndLoss).toEqual(page);
    // A cost added later changes the page, not the report that was saved.
    await prisma.costItem.create({ data: { storeId, itemKey: randomUUID(), version: 1, name: 'Packaging', category: 'OPERATIONS', basis: 'PER_ORDER', amount: 99, currencyCode: 'EGP', effectiveFrom: new Date('2026-01-01') } as never });
    expect(JSON.parse(JSON.stringify(await profitAndLossService.read(storeId, { month: '2026-03' })))).not.toEqual(page);
    expect(((await service.get(storeId, report.id)).content as { profitAndLoss: unknown }).profitAndLoss).toEqual(page);
  });

  it('is partial without a courier and says so; a second report for the period is refused', async () => {
    const storeId = await setup();
    const service = new ReportService(undefined, () => NOW);
    const delivery = await service.create(storeId, null, { ...request, type: 'DELIVERY_SUMMARY' });
    expect(delivery.completeness).toBe('PARTIAL');
    expect(delivery.missing).toEqual([expect.objectContaining({ section: 'courierOutcomes', source: 'COURIER', severity: 'WITHHELD' })]);
    expect(delivery.content).toHaveProperty('fulfilment');
    expect(delivery.content).not.toHaveProperty('courierOutcomes');
    await expect(service.create(storeId, null, { ...request, type: 'DELIVERY_SUMMARY' })).rejects.toMatchObject({ code: 'REPORT_ALREADY_EXISTS' });
  });

  it('the database itself refuses to change or delete a snapshot', async () => {
    const storeId = await setup();
    const snapshot = await new ReportService(undefined, () => NOW).create(storeId, null, request);
    await expect(prisma.reportSnapshot.update({ where: { id: snapshot.id }, data: { content: {} } })).rejects.toThrow(/immutable/);
    await expect(prisma.reportSnapshot.delete({ where: { id: snapshot.id } })).rejects.toThrow(/immutable/);
    expect(await prisma.reportSnapshot.count({ where: { storeId } })).toBe(1);
  });

  it('the privacy purge can delete a whole correction chain in one statement', async () => {
    const storeId = await setup();
    const service = new ReportService(undefined, () => NOW);
    const first = await service.create(storeId, null, request);
    await service.correct(storeId, null, first.id, 'fix');
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.reportSnapshot.deleteMany({ where: { storeId } });
    });
    expect(await prisma.reportSnapshot.count({ where: { storeId } })).toBe(0);
  });
});
