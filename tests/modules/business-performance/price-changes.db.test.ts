import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { addDateDays } from '../../../src/lib/store-dates.js';
import { PriceChangesRepository } from '../../../src/modules/business-performance/price-changes.repository.js';
import { PriceChangesService, priceChangesQuerySchema } from '../../../src/modules/business-performance/price-changes.service.js';
import { UnifiedProductAdsRepository } from '../../../src/modules/intelligence/index.js';
import { PriceChangesMcpToolExecutor } from '../../../src/modules/mcp/tools/price-changes-mcp-tools.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
// 10:00 UTC in Cairo in January is noon (UTC+2). The last complete day is 30 January; the price changed on 20 January.
const NOW = new Date('2026-01-31T10:00:00.000Z');
const CHANGED = '2026-01-20';
const noon = (day: string) => new Date(`${day}T10:00:00.000Z`);
const noAds = { scope: { resolve: async () => ({ states: [], allSelectedAccounts: [], accounts: [] }) }, spend: new UnifiedProductAdsRepository() };
const service = () => new PriceChangesService(undefined, undefined, noAds, () => NOW);
const read = (storeId: string, over: object = {}) => service().read(storeId, priceChangesQuerySchema.parse(over));

async function setup(recordingSince = new Date('2025-06-01T00:00:00Z')) {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Price results', myshopifyDomain: `pr-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const variant = async (title: string, price: number) => {
    const p = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${randomUUID()}`, title, status: 'ACTIVE' } });
    return prisma.productVariant.create({ data: { storeId: store.id, productId: p.id, shopifyVariantId: `v-${randomUUID()}`, title: 'Default Title', price } });
  };
  type Sold = { price?: number; quantity?: number; cost?: number | null; revenue?: number | null; facts?: boolean };
  const order = async (at: Date, v: { id: string; productId: string }, sold: Sold = {}, over: Record<string, unknown> = {}) => {
    const { price = 100, quantity = 1, cost = 40, facts = true } = sold;
    const revenue = sold.revenue === undefined ? price * quantity : sold.revenue;
    const o = await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `o-${randomUUID()}`, name: '#1', shopifyCreatedAt: at, currencyCode: 'EGP', sourceName: 'web', currentTotalAmount: price * quantity, ...over } });
    const line = await prisma.orderLineItem.create({ data: { orderId: o.id, productId: v.productId, variantId: v.id, shopifyLineItemId: `li-${randomUUID()}`, title: 'Line', quantity, currentQuantity: quantity, originalUnitPrice: price, originalTotal: price * quantity, discountedTotal: price * quantity } });
    if (facts) await prisma.orderLineEconomics.create({ data: { storeId: store.id, orderId: o.id, orderLineItemId: line.id, productId: v.productId, variantId: v.id, orderedAt: at, currency: 'EGP', unitsSold: quantity, unitsRefunded: 0, unitsReversed: 0, revenueNet: revenue, cogsNet: cost === null ? null : cost * quantity, computedAt: NOW } });
    return o;
  };
  const tee = await variant('Tee', 80);
  await prisma.variantPriceRecording.upsert({ where: { storeId: store.id }, create: { storeId: store.id, startedAt: recordingSince }, update: { startedAt: recordingSince } });
  const recordChange = (variantId: string, oldPrice: number, newPrice: number, changedAt: Date) => prisma.variantPriceChange.create({ data: { storeId: store.id, variantId, oldPrice, newPrice, currency: 'EGP', changedAt } });
  /** The same sales every day for the ten days before and after the change, two units unless said otherwise. */
  const steadySales = async (v = tee, after: Sold = {}, before: Sold = {}) => {
    for (let i = 1; i <= 10; i += 1) {
      await order(noon(addDateDays(CHANGED, -i)), v, { price: 100, quantity: 2, ...before });
      await order(noon(addDateDays(CHANGED, i)), v, { price: 80, quantity: 2, ...after });
    }
  };
  /** A courier whose parcels of these orders were refused and came back. */
  const cameBack = async (orderIds: string[]) => {
    const connection = await prisma.courierConnection.create({ data: { storeId: store.id, provider: 'BOSTA', status: 'ACTIVE', credentialCiphertext: 'x' } });
    for (const linkedOrderId of orderIds) await prisma.courierShipment.create({ data: { storeId: store.id, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: randomUUID(), kind: 'FORWARD', status: 'RETURNED', linkedOrderId } });
  };
  return { storeId: store.id, cameBack, tee, variant, order, recordChange, steadySales };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.courierShipment.deleteMany({ where: { storeId } });
    await prisma.courierConnection.deleteMany({ where: { storeId } });
    await prisma.refundLineItem.deleteMany({ where: { refund: { order: { storeId } } } });
    await prisma.refund.deleteMany({ where: { order: { storeId } } });
    await prisma.orderLineItem.deleteMany({ where: { order: { storeId } } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.inventorySnapshot.deleteMany({ where: { inventoryItem: { storeId } } });
    await prisma.inventoryItem.deleteMany({ where: { storeId } });
    await prisma.productVariant.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.location.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('Price change results with a real database', () => {
  it('compares the same number of store days on each side, in both courier modes, and the MCP tool agrees', async () => {
    const s = await setup();
    await s.recordChange(s.tee.id, 100, 80, noon(CHANGED));
    await s.steadySales(s.tee, { quantity: 10 }, { quantity: 10 });
    // 00:30 in Cairo on the first day after the change is still 20 January in UTC. It belongs to the after side.
    await s.order(new Date('2026-01-20T22:30:00.000Z'), s.tee, { price: 80 });
    // The day of the change itself is on neither side.
    await s.order(noon(CHANGED), s.tee, { price: 80, quantity: 50 });
    const res = await read(s.storeId);
    expect(res).toMatchObject({ currency: 'EGP', courier: { connected: false }, pagination: { total: 1 } });
    // 10 complete days are one whole week. Before: 7 x 10 = 70 units at 60 profit = 600 a day.
    // After: 70 + 1 = 71 units at 40 profit = 2840, 405.71 a day. Change: -194.29 a day, 2840 - 4200 = -1360 in all.
    // Two standard errors: 2 x sqrt((70 x 3600 + 71 x 1600) / 49) = 172.7.
    expect(res.items[0]).toMatchObject({
      productTitle: 'Tee', variantTitle: null, changedOn: CHANGED, oldPrice: 100, newPrice: 80, changePercent: -20, source: 'SHOPIFY', windowDays: 7, verdict: 'WORSE',
      before: { from: '2026-01-13', to: '2026-01-19', units: 70, unitsPerDay: 10, netRevenue: 7000, profitPerUnit: 60, profitPerDay: 600 },
      after: { from: '2026-01-21', to: '2026-01-27', units: 71, netRevenue: 5680, profitPerUnit: 40, profitPerDay: 405.71 },
      change: { profitPerDay: -194.29, profitTotal: -1360 },
    });
    await prisma.courierConnection.create({ data: { storeId: s.storeId, provider: 'BOSTA', status: 'ACTIVE', credentialCiphertext: 'x' } });
    const withCourier = await read(s.storeId);
    expect(withCourier.courier.connected).toBe(true);
    expect(withCourier.items).toEqual(res.items);
    expect(await new PriceChangesMcpToolExecutor(service()).call(s.storeId, 'metrico_get_price_changes', {})).toEqual(withCourier);
  });

  it('shows unknown profit with its real reason: missing cost, a refund without a value, or costs not ready', async () => {
    for (const [after, reason] of [[{ cost: null }, 'product cost is missing'], [{ revenue: null }, 'no recorded value'], [{ facts: false }, 'still being prepared']] as const) {
      const s = await setup();
      await s.recordChange(s.tee.id, 100, 80, noon(CHANGED));
      await s.steadySales(s.tee, after);
      const item = (await read(s.storeId)).items[0]!;
      expect(item).toMatchObject({ verdict: 'COST_UNKNOWN', after: { units: 14, profitPerDay: null }, change: { profitPerDay: null, profitTotal: null } });
      expect(item.message).toContain(reason);
    }
  });

  describe('a better result while orders can still be lost', () => {
    // 21 to 27 January against 13 to 19 January. The 27th is 4 days old, so not settled.
    // Before: 10 units a day at 20 profit = 200 a day. After: 10 a day at 30 = 300. Two standard errors: 2 x sqrt((70 x 400 + 70 x 900) / 49) = 86.2.
    const start = async () => {
      const s = await setup();
      await s.recordChange(s.tee.id, 100, 80, noon(CHANGED));
      await s.steadySales(s.tee, { quantity: 10, price: 80, cost: 50 }, { quantity: 10, price: 100, cost: 80 });
      return s;
    };
    const first = async (storeId: string) => (await read(storeId)).items[0]!;
    const figures = { before: { units: 70, profitPerDay: 200 }, after: { units: 70, profitPerDay: 300 }, change: { profitPerDay: 100 } };

    it('stands when nothing was lost before, and not when a third of the units before were cancelled', async () => {
      const s = await start();
      expect(await first(s.storeId)).toMatchObject({ verdict: 'BETTER', ...figures });
      // 5 more a day, cancelled: 35 of 105 ordered, a third. After would be 300 x 2 / 3 = 200, the same as before.
      for (let i = 1; i <= 7; i += 1) await s.order(noon(addDateDays(CHANGED, -i)), s.tee, { quantity: 5 }, { cancelledAt: NOW });
      const item = await first(s.storeId);
      // Cancelled units are not sales, so the figures do not move.
      expect(item).toMatchObject({ verdict: 'NO_CLEAR_CHANGE', ...figures });
      expect(item.message).toContain('Recent orders can still be cancelled or refunded');
      // The same share already cancelled after the change: nothing more to take off.
      for (let i = 1; i <= 7; i += 1) await s.order(noon(addDateDays(CHANGED, i)), s.tee, { quantity: 5, price: 80 }, { cancelledAt: NOW });
      expect(await first(s.storeId)).toMatchObject({ verdict: 'BETTER', ...figures });
      // Another store's cancelled orders never count.
      const other = await start();
      expect((await first(other.storeId)).verdict).toBe('BETTER');
    });

    it('counts parcels that came back only with a courier, and a refunded one once', async () => {
      const s = await start();
      const orders = await prisma.order.findMany({ where: { storeId: s.storeId, shopifyCreatedAt: { gte: noon('2026-01-13'), lte: noon('2026-01-15') } }, select: { id: true } });
      expect(orders).toHaveLength(3);
      expect(await first(s.storeId)).toMatchObject({ verdict: 'BETTER', ...figures });
      // 30 of 70 units came back: 43%. After would be 300 x 40 / 70 = 171, less than before.
      await s.cameBack(orders.map((o) => o.id));
      expect(await first(s.storeId)).toMatchObject({ verdict: 'NO_CLEAR_CHANGE', ...figures });
      const outcomes = (courierConnected: boolean) => new PriceChangesRepository().orderOutcomes({ storeId: s.storeId, timezone: 'Africa/Cairo', variantIds: [s.tee.id], from: noon('2026-01-13'), to: noon('2026-01-13'), courierConnected });
      const day = async (courierConnected: boolean) => (await outcomes(courierConnected)).get(s.tee.id)?.get('2026-01-13');
      expect(await day(true)).toEqual({ orderedUnits: 10, removedUnits: 0, lostUnits: 10 });
      expect(await day(false)).toEqual({ orderedUnits: 10, removedUnits: 0, lostUnits: 0 });
      const refunded = await prisma.orderLineItem.findFirstOrThrow({ where: { order: { storeId: s.storeId, shopifyCreatedAt: noon('2026-01-13') } }, select: { id: true, orderId: true } });
      const refund = await prisma.refund.create({ data: { orderId: refunded.orderId, shopifyRefundId: `r-${randomUUID()}`, totalRefunded: 400 } });
      await prisma.refundLineItem.create({ data: { refundId: refund.id, orderLineItemId: refunded.id, quantity: 4, subtotal: 400 } });
      expect(await day(true)).toEqual({ orderedUnits: 10, removedUnits: 4, lostUnits: 10 });
      expect(await day(false)).toEqual({ orderedUnits: 10, removedUnits: 4, lostUnits: 4 });
    });
  });

  it('writes nothing: a read does not build the missing economics', async () => {
    const s = await setup();
    await s.recordChange(s.tee.id, 100, 80, noon(CHANGED));
    await s.steadySales(s.tee, { facts: false });
    const count = () => prisma.orderLineEconomics.count({ where: { storeId: s.storeId } });
    const before = await count();
    await read(s.storeId);
    expect(await count()).toBe(before);
  });

  it('leaves days without stock out of the rates', async () => {
    const s = await setup();
    await s.recordChange(s.tee.id, 100, 80, noon(CHANGED));
    await s.steadySales();
    const location = await prisma.location.create({ data: { storeId: s.storeId, shopifyLocationId: `l-${randomUUID()}`, name: 'Warehouse', fulfillsOnlineOrders: true } });
    const stock = await prisma.inventoryItem.create({ data: { storeId: s.storeId, variantId: s.tee.id, shopifyInventoryItemId: `ii-${randomUUID()}`, tracked: true } });
    for (const [at, available] of [['2026-01-01', 9], ['2026-01-22', 0], ['2026-01-25', 9]] as const) {
      await prisma.inventorySnapshot.create({ data: { inventoryItemId: stock.id, locationId: location.id, available, onHand: available, committed: 0, incoming: 0, reserved: 0, damaged: 0, safetyStock: 0, qualityControl: 0, observedAt: noon(at), source: 'INITIAL_SYNC' } });
    }
    // It sold on all of those days, so they were days on sale whatever the count said at midnight.
    const sold = (await read(s.storeId)).items[0]!;
    expect(sold.after).toMatchObject({ inStockDays: 7, units: 14 });
    expect(sold.alsoChanged.map((a) => a.key)).not.toContain('OUT_OF_STOCK');
    const empty = { storeId: s.storeId, shopifyCreatedAt: { gte: noon('2026-01-22'), lte: noon('2026-01-24') } };
    await prisma.orderLineItem.deleteMany({ where: { order: empty } });
    await prisma.order.deleteMany({ where: empty });
    const item = (await read(s.storeId)).items[0]!;
    // 21 to 27 January without 22, 23 and 24: four days.
    expect(item.after).toMatchObject({ inStockDays: 4, units: 8, unitsPerDay: 2 });
    expect(item.alsoChanged.map((a) => a.key)).toContain('OUT_OF_STOCK');
  });

  it('counts several changes on one store day as one, and cuts the window at the next change', async () => {
    const s = await setup();
    await s.recordChange(s.tee.id, 100, 800, noon(CHANGED));
    await s.recordChange(s.tee.id, 800, 80, new Date('2026-01-20T11:00:00.000Z'));
    await s.recordChange(s.tee.id, 80, 90, noon('2026-01-29'));
    await s.recordChange(s.tee.id, 90, 95, noon('2026-01-30'));
    await s.recordChange(s.tee.id, 95, 90, new Date('2026-01-30T11:00:00.000Z'));
    await s.recordChange(s.tee.id, 101, 100, noon('2026-01-08'));
    await s.steadySales();
    const items = (await read(s.storeId)).items;
    // 21 to 28 January is 8 days: one whole week, the same as the 10 days that have passed, so the later change cut nothing.
    expect(items.map((i) => [i.changedOn, i.oldPrice, i.newPrice, i.windowDays])).toEqual([['2026-01-29', 80, 90, 1], [CHANGED, 100, 80, 7], ['2026-01-08', 101, 100, 7]]);
    expect(items[0]!.verdict).toBe('TOO_EARLY');
    // 9 to 19 January is 11 days, one week instead of three (22 days have passed).
    expect(items[2]!.alsoChanged.map((a) => a.key)).toContain('ANOTHER_PRICE_CHANGE');
  });

  it('reads older changes from online orders only, before recording started', async () => {
    const s = await setup(noon('2026-01-28'));
    await s.steadySales();
    const res = await read(s.storeId);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({ source: 'ORDERS', changedOn: '2026-01-21', oldPrice: 100, newPrice: 80, windowDays: 7 });
    expect(res.items[0]!.id).toMatch(/^ord_/);

    // None of these is a listed price: draft, POS, test, cancelled, B2B, another currency, and one odd order.
    const other = await s.variant('Mug', 100);
    for (let i = 1; i <= 5; i += 1) await s.order(noon(`2026-01-0${i}`), other, { price: 100 });
    const odd = { sourceName: 'shopify_draft_order' };
    for (const over of [odd, { sourceName: 'pos' }, { isTest: true }, { cancelledAt: NOW }, { isB2B: true }, { presentmentCurrencyCode: 'USD' }]) {
      for (const day of ['2026-01-10', '2026-01-11', '2026-01-12']) await s.order(noon(day), other, { price: 55 }, over);
    }
    await s.order(noon('2026-01-13'), other, { price: 1 });
    expect((await read(s.storeId, { productId: other.productId })).items).toEqual([]);
    expect((await read(s.storeId, { productId: s.tee.productId })).pagination.total).toBe(1);
  });

  it('shows a store nothing of another store, even by product id', async () => {
    const [a, b] = [await setup(), await setup()];
    await a.recordChange(a.tee.id, 100, 80, noon(CHANGED));
    await a.steadySales();
    expect((await read(b.storeId)).pagination.total).toBe(0);
    expect((await read(b.storeId, { productId: a.tee.productId })).items).toEqual([]);
  });

  it('reads daily ad spend of a product from exact ads only', async () => {
    const s = await setup();
    const account = await prisma.advertisingAccount.create({ data: { storeId: s.storeId, provider: 'META', providerEntityId: `act-${randomUUID()}`, name: 'A', currency: 'EGP' } });
    const campaign = await prisma.advertisingCampaign.create({ data: { accountId: account.id, providerEntityId: `c-${randomUUID()}`, name: 'C' } });
    const group = await prisma.advertisingGroup.create({ data: { accountId: account.id, campaignId: campaign.id, providerEntityId: `g-${randomUUID()}`, kind: 'AD_SET', name: 'G' } });
    const other = await s.variant('Mug', 50);
    const ad = async (products: string[], deletedAt: Date | null = null) => {
      const row = await prisma.advertisingAd.create({ data: { accountId: account.id, campaignId: campaign.id, groupId: group.id, providerEntityId: `ad-${randomUUID()}`, name: 'Ad', deletedAt } });
      for (const productId of products) await prisma.advertisingProductMapping.create({ data: { adId: row.id, productId, source: 'MANUAL', confidence: 1, isMerchantConfirmed: true } });
      await prisma.advertisingDailyMetric.create({ data: { metricKey: `m-${randomUUID()}`, accountId: account.id, campaignId: campaign.id, groupId: group.id, adId: row.id, level: 'AD', date: new Date('2026-01-10'), currency: 'EGP', spend: 25 } });
    };
    await ad([s.tee.productId]);
    await ad([s.tee.productId, other.productId]);
    // An ad the platform no longer returns still spent that money.
    await ad([s.tee.productId], new Date('2026-01-25'));
    const spend = (storeId: string) => new UnifiedProductAdsRepository().exactDailySpend({ storeId, productIds: [s.tee.productId, other.productId], from: new Date('2026-01-01'), to: new Date('2026-01-31') });
    const result = await spend(s.storeId);
    expect(result.rows).toEqual([{ productId: s.tee.productId, accountId: account.id, currency: 'EGP', date: '2026-01-10', spend: 50 }]);
    expect(result.accounts).toEqual([{ productId: s.tee.productId, accountId: account.id, firstDay: '2026-01-10', lastSyncedAt: expect.any(Date) }]);
    expect(await spend((await setup()).storeId)).toEqual({ rows: [], accounts: [] });
    await prisma.advertisingAccount.delete({ where: { id: account.id } });
  });
});
