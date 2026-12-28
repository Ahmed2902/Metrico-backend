import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { AdsRepository } from '../../../src/modules/ads/ads.repository.js';
import { AdsService } from '../../../src/modules/ads/ads.service.js';
import { UnifiedPaidEntityService } from '../../../src/modules/advertising/paid-entity/paid-entity.service.js';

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
    await prisma.advertisingDailyMetric.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingGroup.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingCampaign.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingAccount.deleteMany({ where: { storeId } });
    await prisma.courierShipment.deleteMany({ where: { storeId } });
    await prisma.courierConnection.deleteMany({ where: { storeId } });
    await prisma.orderRegion.deleteMany({ where: { storeId } });
    await prisma.orderAttributionEvidence.deleteMany({ where: { storeId } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('Ads reads with a real database (AHM-194)', () => {
  it('reads account funds with spend in the account’s own currency, for this store only (AHM-298)', async () => {
    const s = await setup();
    const other = await setup();
    const account = (storeId: string, provider: 'TIKTOK' | 'GOOGLE_ADS') =>
      prisma.advertisingAccount.create({ data: { storeId, provider, providerEntityId: randomUUID(), name: provider, currency: 'USD', providerData: { balance: 40 }, lastSyncedAt: NOW } });
    const mine = await account(s.storeId, 'TIKTOK');
    const google = await account(s.storeId, 'GOOGLE_ADS');
    const theirs = await account(other.storeId, 'TIKTOK');
    const row = (accountId: string, level: string, date: string, spend: number, currency = 'USD') =>
      prisma.advertisingDailyMetric.create({ data: { accountId, metricKey: randomUUID(), level, date: new Date(`${date}T00:00:00.000Z`), currency, spend, impressions: 1, clicks: 0 } as never });
    await row(mine.id, 'AD', '2026-03-14', 10);
    await row(mine.id, 'AD', '2026-03-19', 5);
    await row(mine.id, 'AD', '2026-03-13', 99); // before the window
    await row(mine.id, 'AD', '2026-03-15', 99, 'EGP');
    await row(mine.id, 'CAMPAIGN', '2026-03-14', 10); // the same money one level up
    await row(google.id, 'ACCOUNT', '2026-03-14', 7);
    await row(google.id, 'AD', '2026-03-14', 7);
    const rows = await new AdsRepository().accountFunds(s.storeId, [mine.id, google.id, theirs.id], new Date('2026-03-14T00:00:00Z'), new Date('2026-03-20T00:00:00Z'));
    expect(Object.fromEntries(rows.map((r) => [r.provider, r.spendInWindow]))).toEqual({ TIKTOK: 15, GOOGLE_ADS: 7 });
    expect(rows.find((r) => r.provider === 'TIKTOK')!.providerData).toEqual({ balance: 40 });
  });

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
    // No delivered shipment is linked to these orders, so nothing is credited as delivered (and the query is valid SQL).
    await expect(new AdsRepository().deliveredByProvider(s.storeId, window.from, window.to, 'EGP')).resolves.toEqual([]);
  });

  it('adds up units, product revenue and discounts of credited orders, and leaves a figure Unknown when one order lacks it', async () => {
    const s = await setup();
    const basket = (units: number | null, subtotal: number, discount: number) => ({ currentSubtotalLineItemsQuantity: units, currentSubtotalAmount: subtotal, currentTotalDiscountsAmount: discount });
    const a = await s.order('2026-03-05', 300, basket(2, 280, 20));
    const b = await s.order('2026-03-06', 100, basket(1, 90, 0));
    const c = await s.order('2026-03-07', 100, basket(null, 90, 5));
    const cancelled = await s.order('2026-03-08', 100, { ...basket(9, 900, 90), cancelledAt: at('2026-03-08') });
    await s.evidence(a.id);
    await s.evidence(b.id);
    await s.evidence(c.id, { provider: 'TIKTOK' });
    await s.evidence(cancelled.id);
    const rows = await new AdsRepository().creditedBaskets(s.storeId, window.from, window.to, 'EGP');
    expect(Object.fromEntries(rows.map((r) => [r.provider, r]))).toEqual({
      META: { provider: 'META', orders: 2, units: 3, subtotal: 370, discounts: 20 },
      TIKTOK: { provider: 'TIKTOK', orders: 1, units: null, subtotal: 90, discounts: 5 },
    });
    // Another store never sees them.
    await expect(new AdsRepository().creditedBaskets(randomUUID(), window.from, window.to, 'EGP')).resolves.toEqual([]);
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
    // Refused, and on its way back as a parcel of its own: it came back, it is not only a failed try.
    const refused = await ship('EG-GZ', 'DELIVERY_FAILED');
    await prisma.courierShipment.create({ data: { storeId: s.storeId, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: randomUUID(), kind: 'RETURN_TO_SENDER', status: 'RETURN_IN_PROGRESS', linkedOrderId: refused.linkedOrderId } });
    const rows = await repository.courierOutcomesByRegion(s.storeId, window.from, window.to);
    const byKey = Object.fromEntries(rows.map((r) => [String(r.regionKey), r]));
    expect(byKey['EG-C']).toMatchObject({ shipments: 5, delivered: 2, returned: 1, failed: 1 });
    expect(byKey['EG-ALX']).toMatchObject({ shipments: 1, delivered: 1 });
    expect(byKey['EG-GZ']).toMatchObject({ shipments: 1, delivered: 0, returned: 1, failed: 0 });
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

  it('reads Google daily trend, campaign types, ad groups and asset groups with a real database (AHM-243)', async () => {
    const s = await setup();
    const unique = randomUUID();
    const google = await prisma.advertisingAccount.create({ data: { storeId: s.storeId, provider: 'GOOGLE_ADS', providerEntityId: `cus-${unique}`, name: 'Google', currency: 'EGP' } });
    const camp = (type: string, key: string) => prisma.advertisingCampaign.create({ data: { accountId: google.id, providerEntityId: `camp-${key}-${unique}`, name: `Camp ${key}`, campaignType: type } });
    const search = await camp('SEARCH', 's');
    const pmax = await camp('PERFORMANCE_MAX', 'p');
    const adGroup = await prisma.advertisingGroup.create({ data: { accountId: google.id, campaignId: search.id, providerEntityId: `ag-${unique}`, kind: 'AD_GROUP', name: 'Ad group 1' } });
    const assetGroup = await prisma.advertisingGroup.create({ data: { accountId: google.id, campaignId: pmax.id, providerEntityId: `asg-${unique}`, kind: 'ASSET_GROUP', name: 'Asset group 1' } });
    const m = (over: Record<string, unknown>) =>
      prisma.advertisingDailyMetric.create({ data: { metricKey: `m-${randomUUID()}`, accountId: google.id, date: new Date('2026-03-10T00:00:00.000Z'), currency: 'EGP', spend: 0, impressions: 0, clicks: 0, ...over } as never });
    await m({ level: 'ACCOUNT', spend: 100, impressions: 5000, clicks: 100, conversions: 5, conversionValue: 900 });
    await m({ level: 'ACCOUNT', date: new Date('2026-03-11T00:00:00.000Z'), spend: 40, impressions: 2000, clicks: 30 });
    await m({ level: 'CAMPAIGN', campaignId: search.id, spend: 60, impressions: 3000, clicks: 70, conversions: 3, conversionValue: 500 });
    await m({ level: 'CAMPAIGN', campaignId: pmax.id, spend: 40, impressions: 2000, clicks: 30, conversions: 2, conversionValue: 400 });
    await m({ level: 'GROUP', campaignId: search.id, groupId: adGroup.id, spend: 60, impressions: 3000, clicks: 70, conversions: 3, conversionValue: 500 });
    await m({ level: 'ASSET_GROUP', campaignId: pmax.id, groupId: assetGroup.id, spend: 40, impressions: 2000, clicks: 30, conversions: 2, conversionValue: 400 });

    const account = { id: google.id, provider: 'GOOGLE_ADS', providerEntityId: google.providerEntityId, name: 'Google', currency: 'EGP' };
    const scope = { resolve: async () => ({ accounts: [account] }) } as never;
    const service = new AdsService(undefined, undefined, new UnifiedPaidEntityService(scope), scope, () => NOW);

    const trend = await service.trend(s.storeId, { from: '2026-03-09', to: '2026-03-12', days: 30, provider: 'ALL' });
    const channel = trend.channels[0]!;
    expect(channel.displayLabel).toBe('Google Ads (Beta)');
    expect(channel.totals).toMatchObject({ spend: 140, impressions: 7000, clicks: 130, conversions: 5, conversionValue: 900 });
    expect(channel.days.map((d) => [d.date, d.hasData])).toEqual([['2026-03-09', false], ['2026-03-10', true], ['2026-03-11', true], ['2026-03-12', false]]);
    // 11 March reported no conversions at all: null, not 0.
    expect(channel.days[2]).toMatchObject({ spend: 40, conversions: null, roas: null });
    expect(trend.googleCampaignTypes!.items.map((i) => [i.campaignType, i.spend, i.conversions])).toEqual([['SEARCH', 60, 3], ['PERFORMANCE_MAX', 40, 2]]);

    const groups = await service.entityList(s.storeId, 'GROUP', { provider: 'GOOGLE_ADS', days: 30, from: '2026-03-01', to: '2026-03-20', page: 1, limit: 25 });
    const byName = Object.fromEntries(groups.items.map((i) => [i.entity.name, i]));
    expect(byName['Ad group 1']!.entity.metadata.groupKind).toBe('AD_GROUP');
    expect(byName['Asset group 1']!.entity.metadata.groupKind).toBe('ASSET_GROUP');
    expect(byName['Asset group 1']!.current).toMatchObject({ spend: 40, providerConversions: 2 });
    expect(byName['Ad group 1']!.channel.displayLabel).toBe('Google Ads (Beta)');
    const one = await service.entityList(s.storeId, 'GROUP', { provider: 'ALL', days: 30, page: 1, limit: 25 }, adGroup.id);
    expect(one.items).toHaveLength(1);
    await expect(service.entityList(s.storeId, 'GROUP', { provider: 'ALL', days: 30, page: 1, limit: 25 }, randomUUID())).rejects.toMatchObject({ code: 'ADS_ENTITY_NOT_FOUND' });
  });
});
