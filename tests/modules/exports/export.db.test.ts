import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { ExportService } from '../../../src/modules/exports/export.service.js';
import { ReportService } from '../../../src/modules/reports/report.service.js';
import { shopifyReadService } from '../../../src/modules/shopify/index.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.reportSnapshot.deleteMany({ where: { storeId } });
      await tx.shopifyConnection.deleteMany({ where: { storeId } });
      await tx.order.deleteMany({ where: { storeId } });
      await tx.store.delete({ where: { id: storeId } });
    });
  }
});

async function setup(orderCount: number) {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Exports', myshopifyDomain: `ex-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  await prisma.shopifyConnection.create({ data: { storeId: store.id, status: 'ACTIVE', accessTokenCiphertext: 'x', scopes: [], apiVersion: '2026-01', lastSyncedAt: new Date() } as never });
  for (let i = 0; i < orderCount; i++) {
    await prisma.order.create({
      data: {
        storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: `#${1000 + i}`, shopifyCreatedAt: new Date(Date.UTC(2026, 2, 3, 10, i)), currencyCode: 'EGP',
        currentTotalAmount: i % 7 === 0 ? null : 100 + i, displayFulfillmentStatus: i % 2 === 0 ? 'FULFILLED' : 'UNFULFILLED', displayFinancialStatus: 'PAID', isTest: i % 10 === 0,
      } as never,
    });
  }
  return store.id;
}
async function text(file: { chunks: () => AsyncGenerator<Buffer> }) {
  const parts: Buffer[] = [];
  for await (const chunk of file.chunks()) parts.push(chunk);
  return Buffer.concat(parts).toString();
}
const dataLines = (csv: string) => csv.split('\r\n').filter(Boolean).slice(1);

describeDatabase('exports with a real database (AHM-217)', () => {
  it('the export has exactly as many rows as the list API reports for the same filters, across several pages', async () => {
    const storeId = await setup(230);
    const service = new ExportService();
    for (const filters of [{}, { fulfillmentStatus: 'FULFILLED' }, { isTest: 'false' }, { q: '#10', from: '2026-03-03T00:00:00.000Z' }]) {
      const api = await shopifyReadService.listOrders(storeId, { page: 1, limit: 1, ...filters, ...(filters.isTest ? { isTest: false } : {}) } as never);
      const file = await service.table(storeId, 'orders', 'csv', filters);
      const csv = await text(file);
      expect(file.total).toBe(api.total);
      expect(dataLines(csv)).toHaveLength(api.total);
    }
  });

  it('ignores the page and limit a caller sends: an export is every matching row', async () => {
    const storeId = await setup(120);
    const file = await new ExportService().table(storeId, 'orders', 'csv', { page: '2', limit: '5' });
    expect(dataLines(await text(file))).toHaveLength(120);
  });

  it('writes store-local dates, Unknown for a missing total, and no customer columns', async () => {
    const storeId = await setup(3);
    const csv = await text(await new ExportService().table(storeId, 'orders', 'csv', {}));
    const [header, ...rows] = csv.split('\r\n').filter(Boolean);
    expect(header).toContain('Placed (store time)');
    expect(header!.toLowerCase()).not.toMatch(/customer|email|phone|address/);
    // 10:00 UTC on 3 March is 12:00 in Cairo.
    expect(rows.some((r) => r.includes('2026-03-03 12:00'))).toBe(true);
    expect(rows.some((r) => r.includes(',Unknown,'))).toBe(true);
  });

  it('exports a stored report snapshot as a PDF, with its version in the file name', async () => {
    const storeId = await setup(2);
    const now = new Date('2026-03-10T10:00:00Z');
    const report = await new ReportService(undefined, () => now).create(storeId, null, { type: 'MONEY_SUMMARY', from: '2026-03-02', to: '2026-03-08' });
    const file = await new ExportService().reportPdf(storeId, report.id);
    expect(file.filename).toBe('money-summary-2026-03-02-to-2026-03-08-v1.pdf');
    expect(file.body.subarray(0, 5).toString()).toBe('%PDF-');
    await expect(new ExportService().reportPdf(storeId, randomUUID())).rejects.toMatchObject({ statusCode: 404 });
  });
});
