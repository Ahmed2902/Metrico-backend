import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { AdsRepository } from '../../../src/modules/ads/ads.repository.js';
import { AdsService } from '../../../src/modules/ads/ads.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const at = (iso: string) => new Date(`${iso}T12:00:00.000Z`);
const NOW = at('2026-03-20');
const window = { from: new Date('2026-03-01T00:00:00.000Z'), to: new Date('2026-03-20T23:59:59.999Z') };

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({
    data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Ads', myshopifyDomain: `ads-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' },
  });
  storeIds.push(store.id);
  const order = async (date: string, total: number, extra: Record<string, unknown> = {}) =>
    prisma.order.create({
      data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: `#${randomUUID().slice(0, 4)}`, shopifyCreatedAt: at(date), currencyCode: 'EGP', currentTotalAmount: total, ...extra },
    });
  const evidence = (orderId: string, over: Record<string, unknown> = {}) =>
    prisma.orderAttributionEvidence.create({
      data: {
        storeId: store.id, orderId, version: 1, model: 'LAST_NON_DIRECT', modelVersion: 1, lookbackDays: 7, reason: 'INITIAL', orderPlacedAt: at('2026-03-05'),
        state: 'ATTRIBUTED', channel: 'PAID_SOCIAL', provider: 'META', paid: true, touchCount: 1, touches: [], inputHash: randomUUID().replace(/-/g, '').padEnd(64, '0'), ...over,
      } as never,
    });
  const region = (orderId: string, regionKey: string | null) =>
    prisma.orderRegion.create({ data: { storeId: store.id, orderId, status: regionKey ? 'MATCHED' : 'UNKNOWN', method: regionKey ? 'PROVINCE_CODE' : 'NONE', regionKey } });
  return { storeId: store.id, order, evidence, region };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.courierShipment.deleteMany({ where: { storeId } });
    await prisma.courierConnection.deleteMany({ where: { storeId } });
    await prisma.orderRegion.deleteMany({ where: { storeId } });
    await prisma.orderAttributionEvidence.deleteMany({ where: { storeId } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('Ads reads with a real database (AHM-194)', () => {
  it('counts paid first-party results by provider from the current evidence only, and reports coverage', async () => {
    const s = await setup();
    const a = await s.order('2026-03-05', 300);
    const b = await s.order('2026-03-06', 200);
    const c = await s.order('2026-03-07', 100); // no evidence
    const d = await s.order('2026-03-08', 100, { isTest: true });
    const e = await s.order('2026-03-09', 100, { cancelledAt: at('2026-03-09') });
    const f = await s.order('2026-03-10', 500); // direct only
    await s.evidence(a.id);
    await s.evidence(b.id, { provider: 'GOOGLE' });
    await s.evidence(d.id);
    await s.evidence(e.id);
    await s.evidence(f.id, { state: 'DIRECT_ONLY', channel: 'DIRECT', provider: null, paid: false });
    // A superseded version must not count twice.
    await s.evidence(a.id, { version: 0, supersededAt: at('2026-03-06'), provider: 'TIKTOK' });
    void c;
    const res = await new AdsRepository().firstPartyResults(s.storeId, window.from, window.to, 'EGP');
    expect(Object.fromEntries(res.rows.map((r) => [r.provider, [r.orders, r.revenue]]))).toEqual({ META: [1, 300], GOOGLE: [1, 200] });
    // Genuine orders: a, b, c, f. Evidence on three of them (test and cancelled orders are not in the count).
    expect(res.totalOrders).toBe(4);
    expect(res.ordersWithEvidence).toBe(3);
  });

  it('groups orders by region with a null key for orders that have none, and leaves out test and cancelled orders', async () => {
    const s = await setup();
    const cairo = await s.order('2026-03-05', 100);
    const cairo2 = await s.order('2026-03-06', 50);
    const none = await s.order('2026-03-07', 70);
    const test = await s.order('2026-03-08', 999, { isTest: true });
    await s.region(cairo.id, 'EG-C');
    await s.region(cairo2.id, 'EG-C');
    await s.region(test.id, 'EG-C');
    void none;
    const rows = await new AdsRepository().ordersByRegion(s.storeId, window.from, window.to, 'EGP');
    const byKey = Object.fromEntries(rows.map((r) => [String(r.regionKey), [r.orders, r.revenue]]));
    expect(byKey).toEqual({ 'EG-C': [2, 150], null: [1, 70] });
  });

  it('reads courier outcomes by region from forward shipments only, and ignores cancelled and replaced ones', async () => {
    const s = await setup();
    const repository = new AdsRepository();
    expect(await repository.courierConnected(s.storeId)).toBe(false);
    const connection = await prisma.courierConnection.create({ data: { storeId: s.storeId, provider: 'BOSTA', status: 'ACTIVE', credentialCiphertext: 'x' } });
    expect(await repository.courierConnected(s.storeId)).toBe(true);
    const ship = async (regionKey: string, status: string, over: Record<string, unknown> = {}) => {
      const o = await s.order('2026-03-05', 100);
      await s.region(o.id, regionKey);
      return prisma.courierShipment.create({
        data: { storeId: s.storeId, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: randomUUID(), kind: 'FORWARD', status, linkedOrderId: o.id, ...over } as never,
      });
    };
    await ship('EG-C', 'DELIVERED');
    await ship('EG-C', 'DELIVERED');
    await ship('EG-C', 'RETURNED');
    await ship('EG-C', 'DELIVERY_FAILED');
    await ship('EG-C', 'IN_TRANSIT');
    await ship('EG-C', 'CANCELLED');
    await ship('EG-C', 'DELIVERED', { kind: 'EXCHANGE' });
    const replaced = await ship('EG-ALX', 'DELIVERED');
    const successor = await ship('EG-ALX', 'DELIVERED');
    await prisma.courierShipment.update({ where: { id: replaced.id }, data: { successorShipmentId: successor.id } });
    const rows = await repository.courierOutcomesByRegion(s.storeId, window.from, window.to);
    const byKey = Object.fromEntries(rows.map((r) => [String(r.regionKey), r]));
    expect(byKey['EG-C']).toMatchObject({ shipments: 5, delivered: 2, returned: 1, failed: 1 });
    expect(byKey['EG-ALX']).toMatchObject({ shipments: 1, delivered: 1 });
  });

  it('runs the whole regions read through the service in both courier modes', async () => {
    const s = await setup();
    const o = await s.order('2026-03-05', 120);
    await s.region(o.id, 'EG-GZ');
    const service = new AdsService(undefined, undefined, undefined, undefined, () => NOW);
    const off = await service.regions(s.storeId, { from: '2026-03-01', to: '2026-03-20', days: 30 });
    expect(off.courier.mode).toBe('NO_COURIER');
    expect(off.regions).toHaveLength(1);
    expect(off.regions[0]).toMatchObject({ regionKey: 'EG-GZ', orders: 1, orderValue: 120, delivery: { state: 'NEEDS_COURIER' } });
    const connection = await prisma.courierConnection.create({ data: { storeId: s.storeId, provider: 'BOSTA', status: 'ACTIVE', credentialCiphertext: 'x' } });
    await prisma.courierShipment.create({ data: { storeId: s.storeId, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: randomUUID(), kind: 'FORWARD', status: 'DELIVERED', linkedOrderId: o.id } });
    const on = await service.regions(s.storeId, { from: '2026-03-01', to: '2026-03-20', days: 30 });
    expect(on.courier.mode).toBe('COURIER_CONNECTED');
    expect(on.regions[0]).toMatchObject({ orders: 1, orderValue: 120, delivery: { state: 'COURIER', shipments: 1, delivered: 1, deliveryRate: null, lowSample: true } });
  });

  it('answers the overview for a store with no ad account without failing', async () => {
    const s = await setup();
    const service = new AdsService(undefined, undefined, undefined, undefined, () => NOW);
    const res = await service.overview(s.storeId, { from: '2026-03-01', to: '2026-03-20', days: 30 });
    expect(res.state).toBe('NO_AD_ACCOUNT');
    expect(res.channels.map((c) => c.displayLabel)).toEqual(['Meta', 'TikTok', 'Google Ads (Beta)']);
  });
});
