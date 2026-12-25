import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import type { Prisma } from '../../../src/generated/prisma/client.js';
import { prisma } from '../../../src/lib/prisma.js';
import { resolveAnalyticsWindows } from '../../../src/lib/store-dates.js';
import { AdsRepository } from '../../../src/modules/ads/ads.repository.js';
import { BreakEvenRepository } from '../../../src/modules/ads/break-even.repository.js';
import { AnalyticsRepository, CommerceAnalyticsReadRepository, CommerceAnalyticsService } from '../../../src/modules/analytics-core/index.js';
import { CollectionAnalyticsReadService } from '../../../src/modules/analytics/collections/collection-analytics.read.service.js';
import { DashboardReadRepository } from '../../../src/modules/analytics/dashboard/dashboard.read.repository.js';
import { LegacyProductAdsCompatibilityRepository } from '../../../src/modules/analytics/product-ads/legacy-product-ads-compatibility.repository.js';
import { ProductLeaderboardService } from '../../../src/modules/analytics/product-leaderboard/product-leaderboard.service.js';
import { PriceChangesRepository } from '../../../src/modules/business-performance/price-changes.repository.js';
import { BusinessPerformanceRepository } from '../../../src/modules/business-performance/business-performance.repository.js';
import { MoneyService } from '../../../src/modules/business-performance/money.service.js';
import { CostService } from '../../../src/modules/costs/cost.service.js';
import { OperatingCostService } from '../../../src/modules/costs/operating-cost.service.js';
import { OrderLineEconomicsService } from '../../../src/modules/costs/order-line-economics.service.js';
import { PaymentFeeService } from '../../../src/modules/costs/payment-fee.service.js';
import { ReturnsService } from '../../../src/modules/costs/returns.service.js';
import { ShippingCostService } from '../../../src/modules/costs/shipping.service.js';
import { FeatureFlagRepository } from '../../../src/modules/feature-flags/feature-flags.repository.js';
import { IntelligenceCommerceReadRepository } from '../../../src/modules/intelligence/read/intelligence-commerce.read.repository.js';
import { ShopifyMetricsRepository } from '../../../src/modules/shopify/read/shopify-metrics.repository.js';
import { InventoryMarginRepository } from '../../../src/modules/inventory/inventory-margin.repository.js';
import { allocation } from '../shopify/order/line-value.cases.js';
import { LINES, TAXED_LINES, UNREAD_TAX, type Line } from './order-discount-net.fixture.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = new Date('2026-03-20T12:00:00.000Z');
const AT = new Date('2026-03-05T12:00:00.000Z');
const range = { from: '2026-03-05', to: '2026-03-05', days: 1 };
const windows = resolveAnalyticsWindows(range, 'UTC', NOW);

async function setup(lines: Line[] = LINES) {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `shop-${unique}`, name: 'Discounts', myshopifyDomain: `disc-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'UTC' } });
  storeIds.push(store.id);
  const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${unique}`, title: 'Tee', status: 'ACTIVE' } });
  const variant = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `v-${unique}`, title: 'A' } });
  await prisma.variantCost.create({ data: { variantId: variant.id, amount: 10, currency: 'EGP', source: 'SHOPIFY', effectiveFrom: new Date('2026-01-01') } });
  const collection = await prisma.collection.create({ data: { storeId: store.id, shopifyCollectionId: `c-${unique}`, title: 'All' } });
  await prisma.productCollection.create({ data: { collectionId: collection.id, productId: product.id } });
  const orderIds: string[] = [];
  for (const [i, l] of lines.entries()) {
    const order = await prisma.order.create({
      data: {
        storeId: store.id, shopifyOrderId: randomUUID(), name: `#${i}`, shopifyCreatedAt: AT, currencyCode: 'EGP', displayFulfillmentStatus: 'FULFILLED',
        ...(l.tax ? { taxesIncluded: l.tax.included, currentTotalTaxAmount: l.tax.orderNow, currentShippingAmount: l.tax.shipping ?? '0', currentShippingTaxAmount: l.tax.included === null ? null : (l.tax.shippingTax ?? '0') } : {}),
        lineItems: { create: { shopifyLineItemId: randomUUID(), productId: product.id, variantId: variant.id, title: 'Tee', quantity: l.quantity, currentQuantity: l.current, originalTotal: l.original, discountedTotal: l.discounted, totalDiscount: l.total, ...(l.allocations === null ? {} : { discountAllocations: l.allocations as Prisma.InputJsonValue }), ...(l.tax?.lines ? { taxLines: l.tax.lines as Prisma.InputJsonValue, priceAfterDiscountsBeforeTax: l.tax.left ?? null } : {}) } },
      },
      include: { lineItems: true },
    });
    orderIds.push(order.id);
    for (const [n, [quantity, subtotal]] of l.refunds.entries()) {
      const refund = await prisma.refund.create({ data: { orderId: order.id, shopifyRefundId: randomUUID(), shopifyCreatedAt: AT, totalRefunded: subtotal } });
      await prisma.refundLineItem.create({ data: { refundId: refund.id, orderLineItemId: order.lineItems[0]!.id, quantity, subtotal, tax: l.tax?.refunds?.[n] ?? null, restocked: false } });
    }
  }
  return { storeId: store.id, productId: product.id, orderIds };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.orderLineEconomics.deleteMany({ where: { storeId } });
    await prisma.storeFeatureFlag.deleteMany({ where: { storeId } });
    await prisma.storeFeatureFlagAudit.deleteMany({ where: { storeId } });
    await prisma.refundLineItem.deleteMany({ where: { orderLineItem: { order: { storeId } } } });
    await prisma.refund.deleteMany({ where: { order: { storeId } } });
    await prisma.orderLineItem.deleteMany({ where: { order: { storeId } } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.productCollection.deleteMany({ where: { product: { storeId } } });
    await prisma.collection.deleteMany({ where: { storeId } });
    await prisma.variantCost.deleteMany({ where: { variant: { storeId } } });
    await prisma.productVariant.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

const economics = new OrderLineEconomicsService();
// Past the API, which refuses this key until the refund rule is proven.
const flip = (storeId: string, on: boolean) => new FeatureFlagRepository().set(storeId, 'order-discount-net', on, null);
const withoutTax = (storeId: string, on: boolean) => new FeatureFlagRepository().set(storeId, 'sales-without-tax', on, null);
const revision = async (storeId: string) => (await prisma.storeDataRevision.findUnique({ where: { storeId } }))?.revision ?? 0n;

async function readers(storeId: string, productId: string) {
  const costs = new CostService(undefined, () => NOW);
  const returns = new ReturnsService(undefined, costs, () => NOW);
  const money = await new MoneyService(new BusinessPerformanceRepository(), returns, new ShippingCostService(undefined, () => NOW), new PaymentFeeService(undefined, () => NOW), new OperatingCostService(undefined, () => NOW), { dailySpend: async () => ({ channels: [], connectedProviders: [], accountCount: 0, days: [], blocked: null }) } as never, () => NOW).read(storeId, { ...range, groupBy: 'day', compare: false });
  const aggregate = { storeId, currency: 'EGP', currentFrom: windows.current.instantFrom, currentTo: windows.current.instantTo, comparisonFrom: windows.comparison.instantFrom, comparisonTo: windows.comparison.instantTo };
  const store = { id: storeId, currencyCode: 'EGP', ianaTimezone: 'UTC' } as never;
  const products = new CommerceAnalyticsService(new AnalyticsRepository(), new CommerceAnalyticsReadRepository());
  return {
    money: money.total.revenue.netRevenue,
    statement: money.total,
    quality: money.dataQuality,
    returns: await returns.productSummary(storeId, range),
    leaderboard: await new ProductLeaderboardService().read(storeId, { ...range, limit: 10 } as never, NOW),
    products: (await products.products(store, windows, 1, 10)).items[0]!.current,
    product: await products.product(store, windows, productId),
    collections: (await new CollectionAnalyticsReadService().list({ storeId, currency: 'EGP', windows, page: 1, limit: 10 })).items[0]!.current,
    top: (await new DashboardReadRepository().getTopProducts({ storeId, ...range, now: NOW }))[0]!,
    advisor: (await new IntelligenceCommerceReadRepository().getProductEvidenceAggregates({ storeId, currency: 'EGP', from: aggregate.currentFrom, to: aggregate.currentTo }))[0]!,
    legacy: (await new LegacyProductAdsCompatibilityRepository().netProductRevenueTotals(aggregate)).CURRENT,
    sales: (await new ShopifyMetricsRepository().getProductSales(storeId, productId, { from: windows.current.instantFrom, to: windows.current.instantTo } as never))!.summary,
  };
}

describeDatabase('order-discount-net with a real database', () => {
  it('switch on: every reader gives 161 (worked by hand in the fixture)', async () => {
    const s = await setup();
    await flip(s.storeId, true);
    await economics.rebuildOrders(s.storeId, s.orderIds);
    const r = await readers(s.storeId, s.productId);
    expect(r.money).toMatchObject({ amount: 161, state: 'KNOWN' });
    expect(r.returns.totals).toMatchObject({ netRevenue: expect.closeTo(161, 6), unknownRevenueLines: 0 });
    // Cost: 7 units at 10, none restocked. 161 - 70 = 91.
    for (const metrics of [r.leaderboard.items[0]!.current, r.leaderboard.totals.current, r.products, r.product.current])
      expect(metrics).toMatchObject({ productRevenue: expect.closeTo(307.67, 6), refunds: expect.closeTo(146.67, 6), netProductRevenue: expect.closeTo(161, 6), contributionBeforeAds: expect.closeTo(91, 6), recalculating: false, unknownReasons: {} });
    expect(r.leaderboard.totals).toMatchObject({ netProductRevenue: expect.closeTo(161, 6), reason: null });
    expect(r.product.daily[0]!.netProductRevenue).toBeCloseTo(161, 6);
    expect(r.collections).toMatchObject({ netProductRevenue: expect.closeTo(161, 6), unknownRevenueLines: 0 });
    expect(r.top).toMatchObject({ netRevenue: expect.closeTo(161, 6) });
    expect(r.advisor).toMatchObject({ revenue: expect.closeTo(307.67, 6), refunds: expect.closeTo(146.67, 6), factRevenueNet: expect.closeTo(161, 6) });
    expect(r.legacy).toEqual({ netProductRevenue: expect.closeTo(161, 6), unknownRevenueLines: 0 });
    expect(r.sales).toMatchObject({ grossSales: '307.67', netSales: '161.00' });
  });

  it('switch off: the earlier numbers', async () => {
    const s = await setup();
    await economics.rebuildOrders(s.storeId, s.orderIds);
    const r = await readers(s.storeId, s.productId);
    expect(r.money).toMatchObject({ amount: 234.34 });
    expect(r.leaderboard.items[0]!.current).toMatchObject({ productRevenue: 381, refunds: 200, netProductRevenue: 234.34 });
    expect(r.collections).toMatchObject({ productRevenue: 381, refunds: 200, netProductRevenue: 181 });
    expect(r.top.netRevenue).toBe(181);
    expect(r.legacy.netProductRevenue).toBe(181);
    // This read never capped or prorated: 80 + 66.66.
    expect(r.advisor).toMatchObject({ revenue: 381, refunds: 146.66 });
  });

  it.each([['missing', null], ['an object', { a: 1 }], ['text', 'x'], ['an amount that is not a number', [{ allocatedAmountSet: { shopMoney: { amount: 'abc', currencyCode: 'EGP' } } }]]])('one line with allocations %s: null and a count everywhere, and no query fails', async (_name, allocations) => {
    const s = await setup([...LINES, { ...LINES[1]!, allocations }]);
    await flip(s.storeId, true);
    await economics.rebuildOrders(s.storeId, s.orderIds);
    const r = await readers(s.storeId, s.productId);
    expect(r.money).toMatchObject({ amount: null, state: 'PARTIAL', knownAmount: 161 });
    expect(r.leaderboard.items[0]!.current).toMatchObject({ productRevenue: null, netProductRevenue: null, contributionBeforeAds: null, unknownRevenueLines: 1, unknownReasons: { contributionBeforeAds: 'UNREADABLE_LINES' } });
    expect(r.collections).toMatchObject({ netProductRevenue: null, unknownRevenueLines: 1 });
    expect(r.top).toMatchObject({ netRevenue: null, unknownRevenueLines: 1 });
    expect(r.legacy).toEqual({ netProductRevenue: null, unknownRevenueLines: 1 });
    expect(r.advisor.unknownRevenueLines).toBe(1);
  });

  it('a switch hides the old rows at once, makes the sweep due, drops the cache, and leaves another store alone', async () => {
    const [s, other] = [await setup(), await setup()];
    for (const store of [s, other]) await economics.rebuildOrders(store.storeId, store.orderIds);
    await prisma.analyticsReadCache.create({ data: { storeId: s.storeId, namespace: 'n', keyHash: 'k', revision: 0n, payload: {} } });
    await prisma.workerSignal.deleteMany({ where: { name: 'productEconomics' } });
    const before = await revision(s.storeId);
    const otherBefore = await revision(other.storeId);

    for (const on of [true, false]) {
      await flip(s.storeId, on);
      const waiting = await readers(s.storeId, s.productId);
      expect(waiting.leaderboard.items[0]!.current).toMatchObject({ contributionBeforeAds: null, recalculating: true, unknownReasons: { contributionBeforeAds: 'RECALCULATING' } });
      expect(waiting.leaderboard.recalculating).toBe(true);
      const [product] = await new BreakEvenRepository().productEconomics(s.storeId, windows.current.instantFrom, windows.current.instantTo);
      expect(product).toMatchObject({ recalculatingLines: 4, knownLines: 0, revenue: 0 });
      expect((await prisma.workerSignal.findUnique({ where: { name: 'productEconomics' } }))!.dueAt.getTime()).toBeLessThanOrEqual(Date.now() + 1_000);
      const beforeRebuild = await revision(s.storeId);
      expect(await economics.sweep(200)).toBeGreaterThanOrEqual(4);
      expect(await revision(s.storeId)).toBeGreaterThan(beforeRebuild);
      expect((await readers(s.storeId, s.productId)).leaderboard.items[0]!.current).toMatchObject({ netProductRevenue: expect.closeTo(on ? 161 : 234.34, 6), recalculating: false });
    }
    expect(await revision(s.storeId)).toBeGreaterThan(before);
    expect(await prisma.analyticsReadCache.count({ where: { storeId: s.storeId } })).toBe(0);
    expect(await revision(other.storeId)).toBe(otherBefore);
    expect((await readers(other.storeId, other.productId)).leaderboard.items[0]!.current).toMatchObject({ netProductRevenue: 234.34, recalculating: false });
  });

  it('a switch in plain SQL does the same, and writing the same value again does nothing', async () => {
    const s = await setup();
    await prisma.$executeRaw`INSERT INTO "StoreFeatureFlag" ("storeId", "key", "enabled") VALUES (${s.storeId}::uuid, 'order-discount-net', TRUE)`;
    const after = await revision(s.storeId);
    await flip(s.storeId, true);
    await prisma.$executeRaw`INSERT INTO "StoreFeatureFlag" ("storeId", "key", "enabled") VALUES (${s.storeId}::uuid, 'business-alerts', TRUE)`;
    expect(await revision(s.storeId)).toBe(after);
    await prisma.$executeRaw`DELETE FROM "StoreFeatureFlag" WHERE "storeId" = ${s.storeId}::uuid AND "key" = 'order-discount-net'`;
    expect(await revision(s.storeId)).toBe(after + 1n);
  });

  it('credited sales and return on ads are unknown while an order waits, not smaller', async () => {
    const s = await setup();
    await economics.rebuildOrders(s.storeId, s.orderIds);
    await prisma.orderAttributionEvidence.create({
      data: { storeId: s.storeId, orderId: s.orderIds[1]!, version: 1, model: 'LAST_NON_DIRECT', modelVersion: 1, lookbackDays: 7, reason: 'INITIAL', orderPlacedAt: AT, state: 'ATTRIBUTED', channel: 'PAID_SOCIAL', provider: 'META', paid: true, basis: 'CLICK_ID', touchCount: 1, winningIndex: 0, touches: [{ campaignExternalId: 'c' }], inputHash: `${randomUUID()}${randomUUID()}`.replaceAll('-', '') },
    });
    const read = async () => ({
      sales: await new AdsRepository().productSales(s.storeId, windows.current.instantFrom, windows.current.instantTo, 'EGP'),
      credited: await new BreakEvenRepository().attributedResults(s.storeId, windows.current.instantFrom, windows.current.instantTo, 'EGP'),
    });
    expect(await read()).toMatchObject({ sales: [{ sales: 81 }], credited: [{ netRevenue: 81, unknownRevenue: null }] });
    await flip(s.storeId, true);
    expect(await read()).toMatchObject({ sales: [{ sales: null, recalculatingLines: 1 }], credited: [{ netRevenue: null, unknownRevenue: 'RECALCULATING', orders: 1 }] });
    await prisma.orderAttributionEvidence.deleteMany({ where: { storeId: s.storeId } });
  });

  it('a unit margin waits for every line of the variant', async () => {
    // Two orders of 5 x 100 with 50 off each: (900 - 10 x 10) / 10 = 80 a unit. With the switch off 1,000 - 100: 90.
    const five: Line = { original: '500.00', discounted: '500.00', total: '0.00', allocations: [allocation('50.00')], quantity: 5, current: 5, refunds: [] };
    const s = await setup([five, five]);
    const margins = async () => (await new InventoryMarginRepository().unitContribution(s.storeId, 'EGP', windows.current.instantFrom, windows.current.instantTo)).map((m) => [m.amount, m.netUnits]);
    await economics.rebuildOrders(s.storeId, s.orderIds);
    expect(await margins()).toEqual([[90, 10]]);
    await flip(s.storeId, true);
    expect(await margins()).toEqual([]);
    await economics.rebuildOrders(s.storeId, [s.orderIds[0]!]);
    expect(await margins()).toEqual([]);
    await economics.rebuildOrders(s.storeId, s.orderIds);
    expect(await margins()).toEqual([[80, 10]]);
  });

  it('an attributed order without lines does not wait for ever', async () => {
    const s = await setup([]);
    const order = await prisma.order.create({ data: { storeId: s.storeId, shopifyOrderId: randomUUID(), name: '#x', shopifyCreatedAt: AT, currencyCode: 'EGP' } });
    await prisma.orderAttributionEvidence.create({
      data: { storeId: s.storeId, orderId: order.id, version: 1, model: 'LAST_NON_DIRECT', modelVersion: 1, lookbackDays: 7, reason: 'INITIAL', orderPlacedAt: AT, state: 'ATTRIBUTED', channel: 'PAID_SOCIAL', provider: 'META', paid: true, basis: 'CLICK_ID', touchCount: 1, winningIndex: 0, touches: [{ campaignExternalId: 'c' }], inputHash: `${randomUUID()}${randomUUID()}`.replaceAll('-', '') },
    });
    await flip(s.storeId, true);
    expect(await new BreakEvenRepository().attributedResults(s.storeId, windows.current.instantFrom, windows.current.instantTo, 'EGP')).toMatchObject([{ netRevenue: null, unknownRevenue: null, orders: 1 }]);
    await prisma.orderAttributionEvidence.deleteMany({ where: { storeId: s.storeId } });
  });

  it('sales without tax: every reader gives 340 (worked by hand in the fixture), old rows wait, and an unread order is named', async () => {
    const s = await setup(TAXED_LINES);
    await flip(s.storeId, true);
    await economics.rebuildOrders(s.storeId, s.orderIds);
    const before = await revision(s.storeId);
    await withoutTax(s.storeId, true);
    expect(await revision(s.storeId)).toBeGreaterThan(before);
    // Before the rebuild an unread line already says why: the tax, read live.
    await prisma.order.update({ where: { id: s.orderIds[1]! }, data: { taxesIncluded: null } });
    expect((await readers(s.storeId, s.productId)).leaderboard.items[0]!.current).toMatchObject({ netProductRevenue: null, unknownReasons: { netProductRevenue: 'TAX_NOT_READ' } });
    await prisma.order.update({ where: { id: s.orderIds[1]! }, data: { taxesIncluded: true } });
    // The price-change report's discount holds VAT like the listed price: 22.80 off the first order, nothing more.
    const discountTotal = [...(await new PriceChangesRepository().variantDays({ storeId: s.storeId, timezone: 'UTC', currency: 'EGP', variantIds: [(await prisma.productVariant.findFirstOrThrow({ where: { storeId: s.storeId } })).id], from: windows.current.instantFrom, to: windows.current.instantTo })).values()][0]!;
    expect([...discountTotal.values()][0]).toMatchObject({ listTotal: 549, discountTotal: 22.8 });
    // The rows of the discount rule are hidden at once: revenue is read live, profit waits.
    expect((await readers(s.storeId, s.productId)).leaderboard.items[0]!.current).toMatchObject({ contributionBeforeAds: null, recalculating: true, unknownReasons: { contributionBeforeAds: 'RECALCULATING' } });
    await economics.rebuildOrders(s.storeId, s.orderIds);

    const r = await readers(s.storeId, s.productId);
    expect(r.statement.revenue).toMatchObject({ grossSales: { amount: 549 }, discounts: { amount: 22.8 }, refunds: { amount: 159.6 }, taxInPrices: { amount: 26.6 }, netRevenue: { amount: 340 }, shippingCharged: { amount: 60 } });
    expect(r.statement.taxCollected).toMatchObject({ amount: 49 });
    expect(r.returns.totals).toMatchObject({ netRevenue: expect.closeTo(340, 6), unknownRevenueLines: 0 });
    for (const metrics of [r.leaderboard.items[0]!.current, r.products, r.product.current])
      expect(metrics).toMatchObject({ productRevenue: expect.closeTo(480, 6), refunds: expect.closeTo(140, 6), netProductRevenue: expect.closeTo(340, 6), contributionBeforeAds: expect.closeTo(280, 6), unknownReasons: {} });
    expect(r.collections).toMatchObject({ netProductRevenue: expect.closeTo(340, 6), unknownRevenueLines: 0 });
    expect(r.top).toMatchObject({ netRevenue: expect.closeTo(340, 6) });
    expect(r.advisor).toMatchObject({ revenue: expect.closeTo(480, 6), refunds: expect.closeTo(140, 6), factRevenueNet: expect.closeTo(340, 6) });
    expect(r.legacy).toEqual({ netProductRevenue: expect.closeTo(340, 6), unknownRevenueLines: 0 });
    expect(r.sales).toMatchObject({ netSales: '340.00' });
    const flags = new FeatureFlagRepository();
    expect(await flags.ordersWithUnreadTax(s.storeId, new Date(0))).toEqual({ orders: 5, unread: 0 });

    // One order of 114.00 from before tax was stored, with tax on it.
    const line = await prisma.orderLineItem.findFirstOrThrow({ where: { orderId: s.orderIds[1]! } });
    await prisma.order.update({ where: { id: s.orderIds[1]! }, data: { taxesIncluded: UNREAD_TAX.tax!.included } });
    await economics.rebuildOrders(s.storeId, s.orderIds);
    const u = await readers(s.storeId, s.productId);
    expect(u.money).toMatchObject({ amount: null, knownAmount: 240, state: 'PARTIAL' });
    expect(u.quality).toContainEqual(expect.objectContaining({ code: 'TAX_NOT_READ', count: 1 }));
    expect(u.leaderboard.totals).toMatchObject({ netProductRevenue: null, reason: 'TAX_NOT_READ' });
    expect(u.top).toMatchObject({ netRevenue: null, unknownRevenueLines: 1 });
    expect(u.collections).toMatchObject({ netProductRevenue: null, unknownRevenueLines: 1 });
    expect(await prisma.orderLineEconomics.findUnique({ where: { orderLineItemId: line.id } })).toMatchObject({ revenueNet: null, taxNotRead: true, withoutTax: true });
    expect((await new BreakEvenRepository().productEconomics(s.storeId, windows.current.instantFrom, windows.current.instantTo))[0]).toMatchObject({ unreadableLines: 1, taxNotReadLines: 1 });
    expect(await flags.ordersWithUnreadTax(s.storeId, new Date(0))).toEqual({ orders: 5, unread: 1 });

    // Off again: the discount rule's own numbers. 102.60 + 114 + 100 + 0 + 50.
    await withoutTax(s.storeId, false);
    await economics.rebuildOrders(s.storeId, s.orderIds);
    const off = await readers(s.storeId, s.productId);
    expect(off.money).toMatchObject({ amount: expect.closeTo(366.6, 6) });
    expect(off.statement.revenue).not.toHaveProperty('taxInPrices');
    expect(off.statement.revenue.shippingCharged).toMatchObject({ amount: 67 });
  });
});
