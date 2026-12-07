import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { OrderAttributionService } from '../../../src/modules/pixel/attribution/order-attribution.service.js';
import { OrderAttributionRepository } from '../../../src/modules/pixel/attribution/order-attribution.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const placed = new Date('2026-03-10T12:00:00.000Z');

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Attribution', myshopifyDomain: `attr-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const order = await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${unique}`, name: '#1', shopifyCreatedAt: placed, currencyCode: 'EGP', currentTotalAmount: 100 } });
  const session = async (browserSessionId: string, startedAt: string, orderId: string | null) =>
    prisma.storefrontSession.create({
      data: { storeId: store.id, browserSessionId, anonymousVisitorId: 'visitor-1', startedAt: new Date(startedAt), endedAt: new Date(startedAt), lastSourceReceivedAt: new Date(startedAt), eventCount: 1, orderId, orderLinkStatus: orderId ? 'LINKED' : 'NONE', retentionExpiresAt: new Date('2027-01-01T00:00:00.000Z') },
    });
  const touch = (sessionId: string, eventAt: string, channel: string, extra: Record<string, unknown> = {}) =>
    prisma.storefrontSessionTouch.create({ data: { sessionId, ordinal: 1, eventAt: new Date(eventAt), source: 'META', acquisitionChannel: channel, acquisitionProvider: channel === 'PAID_SEARCH' ? 'GOOGLE' : 'META', acquisitionPaid: channel.startsWith('PAID'), acquisitionBasis: 'CLICK_ID', ...extra } });
  return { storeId: store.id, orderId: order.id, session, touch };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.orderAttributionEvidence.deleteMany({ where: { storeId } });
    await prisma.storefrontSessionTouch.deleteMany({ where: { session: { storeId } } });
    await prisma.storefrontSession.deleteMany({ where: { storeId } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('order attribution evidence (database)', () => {
  it('writes version 1, then a late touch writes version 2 and keeps version 1 as superseded', async () => {
    const { storeId, orderId, session, touch } = await setup();
    const service = new OrderAttributionService(new OrderAttributionRepository(), () => new Date('2026-03-10T13:00:00.000Z'));
    const s1 = await session('browser-1', '2026-03-09T10:00:00.000Z', orderId);
    await touch(s1.id, '2026-03-09T10:00:00.000Z', 'PAID_SOCIAL', { metaClickId: 'fb.SECRET-CLICK', metaAdExternalId: '3003' });

    expect(await service.recompute(storeId, orderId)).toMatchObject({ outcome: 'WRITTEN', version: 1 });
    expect(await service.recompute(storeId, orderId)).toMatchObject({ outcome: 'UNCHANGED', version: 1 });

    // A delayed event arrives from an earlier session of the same visitor, in another channel, later than the first touch.
    const s2 = await session('browser-2', '2026-03-10T08:00:00.000Z', null);
    await touch(s2.id, '2026-03-10T08:00:00.000Z', 'PAID_SEARCH', { googleClickId: 'gclid-SECRET' });
    const out = await service.recomputeForSession(storeId, { visitorId: 'visitor-1', orderId: null, startedAt: s2.startedAt, endedAt: s2.endedAt });
    expect(out).toEqual([{ orderId, outcome: 'WRITTEN', version: 2 }]);

    const rows = await prisma.orderAttributionEvidence.findMany({ where: { orderId }, orderBy: { version: 'asc' } });
    expect(rows.map((r) => [r.version, r.reason, r.channel, r.supersededAt !== null])).toEqual([[1, 'INITIAL', 'PAID_SOCIAL', true], [2, 'LATE_TOUCH', 'PAID_SEARCH', false]]);
    expect(rows.every((r) => r.source === 'METRICO_FIRST_PARTY')).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('SECRET');

    const read = await service.read(storeId, orderId);
    expect(read.current).toMatchObject({ version: 2, channel: 'PAID_SEARCH', provider: 'GOOGLE' });
    expect(read.versions.map((v) => v.version)).toEqual([2, 1]);
  });

  it('two writers racing for the same version cannot both win', async () => {
    const { storeId, orderId } = await setup();
    const repo = new OrderAttributionRepository();
    const { computeOrderAttribution } = await import('../../../src/modules/pixel/attribution/order-attribution.model.js');
    const result = computeOrderAttribution({ orderPlacedAt: placed, touches: [] });
    const [a, b] = await Promise.all([repo.appendVersion(storeId, orderId, 0, result, 'INITIAL', new Date()), repo.appendVersion(storeId, orderId, 0, result, 'INITIAL', new Date())]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(await prisma.orderAttributionEvidence.count({ where: { orderId } })).toBe(1);
  });

  it('is removed with the order and the store', async () => {
    const { storeId, orderId, session, touch } = await setup();
    const service = new OrderAttributionService(new OrderAttributionRepository());
    const s1 = await session('browser-1', '2026-03-09T10:00:00.000Z', orderId);
    await touch(s1.id, '2026-03-09T10:00:00.000Z', 'PAID_SOCIAL');
    await service.recompute(storeId, orderId);
    expect(await prisma.orderAttributionEvidence.count({ where: { storeId } })).toBe(1);
    await prisma.storefrontSessionTouch.deleteMany({ where: { session: { storeId } } });
    await prisma.storefrontSession.deleteMany({ where: { storeId } });
    await prisma.order.delete({ where: { id: orderId } });
    expect(await prisma.orderAttributionEvidence.count({ where: { storeId } })).toBe(0);
  });
});
