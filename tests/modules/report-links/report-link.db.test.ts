import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { ReportLinkService } from '../../../src/modules/report-links/report-link.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const DAY = 86_400_000;

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.reportPublicLink.deleteMany({ where: { storeId } });
      await tx.reportSnapshot.deleteMany({ where: { storeId } });
      await tx.shopifyConnection.deleteMany({ where: { storeId } });
      await tx.order.deleteMany({ where: { storeId } });
      await tx.store.delete({ where: { id: storeId } });
    });
  }
});

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Links', myshopifyDomain: `lk-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  await prisma.shopifyConnection.create({ data: { storeId: store.id, status: 'ACTIVE', accessTokenCiphertext: 'x', scopes: [], apiVersion: '2026-01', lastSyncedAt: new Date() } as never });
  // A snapshot whose content wrongly carries order-level details: the public view must still not show them.
  const report = await prisma.reportSnapshot.create({
    data: {
      storeId: store.id, type: 'MONEY_SUMMARY', periodFrom: new Date('2026-03-02'), periodTo: new Date('2026-03-08'), timezone: 'Africa/Cairo', version: 1, completeness: 'COMPLETE', missing: [], sources: [{ source: 'SHOPIFY', state: 'READY', lastSuccessAt: '2026-03-09T00:00:00Z' }],
      content: { commerce: { revenue: 500, links: [{ type: 'ORDER', id: 'order-internal-id', label: '#1001' }], customerEmail: 'buyer@example.com' } }, courierMode: 'none', versions: {}, contractVersion: 1,
    },
  });
  return { storeId: store.id, reportId: report.id };
}

describeDatabase('public report links with a real database (AHM-218)', () => {
  it('serves the aggregate view, counts it, logs country only, and shows no order or customer detail', async () => {
    const { storeId, reportId } = await setup();
    const service = new ReportLinkService();
    const created = await service.create(storeId, null, { reportId });
    const view = await service.publicRead(created.token, 'EG');
    expect(view.content).toEqual({ commerce: { revenue: 500 } });
    const text = JSON.stringify(view);
    for (const leaked of ['#1001', 'order-internal-id', 'buyer@example.com', storeId, reportId]) expect(text).not.toContain(leaked);

    const log = await service.accessLog(storeId, created.id, 10);
    expect(log.link).toMatchObject({ status: 'ACTIVE', viewCount: 1 });
    expect(log.accesses).toEqual([{ occurredAt: expect.any(Date), event: 'VIEWED', country: 'EG' }]);
    const stored = await prisma.reportPublicLink.findUniqueOrThrow({ where: { id: created.id } });
    expect(stored.tokenHash).not.toBe(created.token);
    expect(JSON.stringify(stored)).not.toContain(created.token);
  });

  it('revoked and expired links return 404, and so does a link whose store was uninstalled', async () => {
    const { storeId, reportId } = await setup();
    const service = new ReportLinkService();
    const revoked = await service.create(storeId, null, { reportId });
    await service.revoke(storeId, null, revoked.id);
    await expect(service.publicRead(revoked.token, null)).rejects.toMatchObject({ statusCode: 404 });
    // Revoking again is harmless and keeps the first revocation time.
    const first = (await service.revoke(storeId, null, revoked.id)).revokedAt;
    expect((await service.revoke(storeId, null, revoked.id)).revokedAt).toEqual(first);

    const short = await service.create(storeId, null, { reportId, expiresInDays: 1 });
    const later = new ReportLinkService(undefined, () => new Date(Date.now() + 2 * DAY));
    await expect(later.publicRead(short.token, null)).rejects.toMatchObject({ statusCode: 404 });
    const events = (await service.accessLog(storeId, short.id, 10)).accesses.map((a) => a.event);
    expect(events).toEqual(['EXPIRED']);

    const live = await service.create(storeId, null, { reportId });
    await expect(service.publicRead(live.token, null)).resolves.toBeTruthy();
    await prisma.shopifyConnection.updateMany({ where: { storeId }, data: { status: 'UNINSTALLED' } });
    await expect(service.publicRead(live.token, null)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('drops access rows older than 90 days when a new one is written', async () => {
    const { storeId, reportId } = await setup();
    const service = new ReportLinkService();
    const created = await service.create(storeId, null, { reportId });
    await prisma.reportLinkAccess.create({ data: { linkId: created.id, event: 'VIEWED', country: 'EG', occurredAt: new Date(Date.now() - 91 * DAY) } });
    await service.publicRead(created.token, null);
    expect(await prisma.reportLinkAccess.count({ where: { linkId: created.id } })).toBe(1);
  });

  it('a link to a report of another store cannot be made, and another store cannot list or revoke it', async () => {
    const a = await setup();
    const b = await setup();
    const service = new ReportLinkService();
    await expect(service.create(b.storeId, null, { reportId: a.reportId })).rejects.toMatchObject({ statusCode: 404 });
    const link = await service.create(a.storeId, null, { reportId: a.reportId });
    expect((await service.list(b.storeId)).links).toHaveLength(0);
    await expect(service.revoke(b.storeId, null, link.id)).rejects.toMatchObject({ statusCode: 404 });
  });
});
