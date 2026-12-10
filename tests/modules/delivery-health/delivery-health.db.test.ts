import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { DeliveryHealthService } from '../../../src/modules/delivery-health/delivery-health.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = new Date('2026-03-10T10:00:00.000Z');
const at = (iso: string) => new Date(iso);
const SECRET_CLICK_ID = 'fbclid-SECRET-click-id-123';
const SECRET_ERROR = 'provider said: user@example.com rejected';

async function setup(mode: 'LIVE' | 'SHADOW' = 'LIVE') {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Delivery', myshopifyDomain: `del-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  await prisma.shopifyConnection.create({ data: { storeId: store.id, status: 'ACTIVE', accessTokenCiphertext: 'x', apiVersion: '2026-01', installedAt: at('2026-01-01T00:00:00.000Z') } });
  const destination = await prisma.conversionDestination.create({ data: { storeId: store.id, provider: 'META', externalId: `px-${unique}`, status: 'ACTIVE', configJson: { deliveryMode: mode } } });
  const order = (name: string, iso: string, extra: Record<string, unknown> = {}) =>
    prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name, shopifyCreatedAt: at(iso), currencyCode: 'EGP', currentTotalAmount: 100, ...extra } });
  const delivery = (orderId: string | null, iso: string, status: string, extra: Record<string, unknown> = {}) =>
    prisma.conversionDelivery.create({
      data: {
        storeId: store.id, destinationId: destination.id, provider: 'META', eventKey: randomUUID(), eventName: 'PURCHASE', eventAt: at(iso), status, sourceOrderId: orderId,
        clickId: SECRET_CLICK_ID, clickIdKind: 'META', lastError: SECRET_ERROR, ...extra,
      } as never,
    });
  return { storeId: store.id, order, delivery };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.conversionDelivery.deleteMany({ where: { storeId } });
    await prisma.conversionDestination.deleteMany({ where: { storeId } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.shopifyConnection.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('Event delivery health with a real database (AHM-235)', () => {
  /** Ten genuine Shopify orders: 4 accepted, 1 waiting, 2 failed, 1 excluded, 2 never queued. Plus ones that must not count. */
  async function fixture(mode: 'LIVE' | 'SHADOW' = 'LIVE') {
    const s = await setup(mode);
    const accepted = [] as string[];
    for (let i = 0; i < 4; i += 1) {
      const o = await s.order(`#A${i}`, '2026-03-08T09:00:00.000Z');
      accepted.push(o.id);
      await s.delivery(o.id, '2026-03-08T09:00:00.000Z', 'DELIVERED', { deliveredAt: i === 0 ? at('2026-03-10T08:00:00.000Z') : at('2026-03-08T09:05:00.000Z'), matchCoverage: { clickId: true, browserId: i < 2, email: false } });
    }
    const waiting = await s.order('#W', '2026-03-09T09:00:00.000Z');
    await s.delivery(waiting.id, '2026-03-09T09:00:00.000Z', 'RETRY');
    for (let i = 0; i < 2; i += 1) {
      const o = await s.order(`#F${i}`, '2026-03-09T10:00:00.000Z');
      await s.delivery(o.id, '2026-03-09T10:00:00.000Z', 'DEAD', { reasonCode: 'CONNECTION_REAUTH_REQUIRED' });
    }
    const excluded = await s.order('#X', '2026-03-09T11:00:00.000Z');
    await s.delivery(excluded.id, '2026-03-09T11:00:00.000Z', 'SKIPPED', { reasonCode: 'CONSENT_BLOCKED' });
    await s.order('#N1', '2026-03-09T12:00:00.000Z');
    await s.order('#N2', '2026-03-09T13:00:00.000Z');
    // These are not Shopify purchases for the gap: a test order, a cancelled order, and one outside the window.
    const test = await s.order('#T', '2026-03-09T14:00:00.000Z', { isTest: true });
    await s.delivery(test.id, '2026-03-09T14:00:00.000Z', 'DELIVERED');
    await s.order('#C', '2026-03-09T15:00:00.000Z', { cancelledAt: at('2026-03-09T16:00:00.000Z') });
    await s.order('#OLD', '2026-02-01T09:00:00.000Z');
    // A delivery test and a funnel event are not purchases in the gap.
    await s.delivery(null, '2026-03-09T17:00:00.000Z', 'DELIVERED', { isTestDelivery: true });
    await s.delivery(null, '2026-03-09T18:00:00.000Z', 'DELIVERED', { eventName: 'ADD_TO_CART' });
    return s;
  }
  const service = () => new DeliveryHealthService(undefined, () => NOW);

  it('gap check matches the Shopify order counts of the fixture', async () => {
    const s = await fixture();
    const res = await service().read(s.storeId, { from: '2026-03-04', to: '2026-03-10', compare: 'false' });
    const meta = res.providers.find((p) => p.provider === 'META')!;
    expect(meta.state).toBe('LIVE');
    expect(meta.purchaseGap).toMatchObject({ state: 'KNOWN', shopifyOrders: 10, accepted: 4, waiting: 1, failed: 2, excluded: 1, notQueued: 2, gapRate: 0.6, unexplainedGapRate: 0.4 });
    const g = meta.purchaseGap;
    expect(g.accepted + g.waiting + g.failed + g.excluded + g.notQueued).toBe(g.shopifyOrders);
    expect(await prisma.order.count({ where: { storeId: s.storeId, isTest: false, cancelledAt: null, shopifyCreatedAt: { gte: at('2026-03-04T00:00:00.000Z') } } })).toBe(g.shopifyOrders);
    // The daily series comes from Shopify orders, so it adds up to the gap and covers every day of the period.
    expect(meta.purchaseSeries).toHaveLength(7);
    expect(meta.purchaseSeries.reduce((n, p) => n + p.shopifyOrders, 0)).toBe(10);
    expect(meta.purchaseSeries.reduce((n, p) => n + p.accepted, 0)).toBe(4);
    // The other platforms have no destination and no deliveries: Unknown signals, not a failure.
    expect(res.providers.filter((p) => p.provider !== 'META').every((p) => p.state === 'NO_DESTINATION' && p.purchases.accepted === 0)).toBe(true);
  });

  it('counts purchase deliveries by outcome, buckets days in the store timezone, and counts late ones', async () => {
    const s = await fixture();
    const res = await service().read(s.storeId, { from: '2026-03-04', to: '2026-03-10', compare: 'false' });
    const meta = res.providers.find((p) => p.provider === 'META')!;
    // The test-order delivery is a real purchase delivery row (DELIVERED), so it is counted here but not in the gap.
    expect(meta.purchases).toMatchObject({ accepted: 5, failed: 2, inFlight: 1, skipped: 1, late: 1 });
    expect(meta.purchases.failedByReason).toEqual({ CONNECTION_REAUTH_REQUIRED: 2 });
    expect(meta.purchases.skippedByReason).toEqual({ CONSENT_BLOCKED: 1 });
    const day = (date: string) => meta.series.find((p) => p.eventName === 'PURCHASE' && p.date === date)!;
    expect(day('2026-03-08').accepted).toBe(5 - 1);
    expect(day('2026-03-09')).toMatchObject({ accepted: 0 + 1, failed: 2, inFlight: 1, skipped: 1 });
    expect(meta.events.find((e) => e.eventName === 'ADD_TO_CART')).toMatchObject({ accepted: 1, supported: true });
    expect(meta.match).toMatchObject({ state: 'KNOWN', measured: 4 });
    expect(meta.match.coverage).toMatchObject({ clickId: 1, browserId: 0.5, email: 0 });
  });

  it('returns no identifier, error text or order data', async () => {
    const s = await fixture();
    const text = JSON.stringify(await service().read(s.storeId, { from: '2026-03-04', to: '2026-03-10' }));
    expect(text).not.toContain(SECRET_CLICK_ID);
    expect(text).not.toContain('example.com');
    expect(text).not.toContain('SECRET');
    expect(text).not.toMatch(/gid:\/\/shopify/);
    expect(text).not.toMatch(/lastError|clickId"\s*:\s*"|sourceOrderId|shopifyOrderId/);
  });

  it('excludes test deliveries from every count', async () => {
    const s = await setup();
    await s.delivery(null, '2026-03-09T09:00:00.000Z', 'DELIVERED', { isTestDelivery: true });
    const res = await service().read(s.storeId, { from: '2026-03-04', to: '2026-03-10', compare: 'false' });
    expect(res.providers[0]!.purchases.accepted).toBe(0);
  });

  it('shows shadow mode as shadow so it raises no alert', async () => {
    const s = await fixture('SHADOW');
    const meta = (await service().read(s.storeId, { from: '2026-03-04', to: '2026-03-10', compare: 'false' })).providers[0]!;
    expect(meta.state).toBe('SHADOW');
    expect(meta.alerts).toEqual([]);
  });

  it('compares with the previous period of the same length', async () => {
    const s = await setup();
    const o = await s.order('#P', '2026-03-01T09:00:00.000Z');
    await s.delivery(o.id, '2026-03-01T09:00:00.000Z', 'DELIVERED');
    const res = await service().read(s.storeId, { from: '2026-03-04', to: '2026-03-10' });
    expect(res.previous!.range).toEqual({ from: '2026-02-25', to: '2026-03-03' });
    expect(res.previous!.providers[0]).toMatchObject({ provider: 'META', purchases: { accepted: 1 }, purchaseGap: { shopifyOrders: 1, accepted: 1 } });
    expect(res.providers[0]!.purchases.accepted).toBe(0);
  });
});
