import { describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ order: { findFirst: vi.fn() }, storeFeatureFlag: { findMany: vi.fn() } }));
vi.mock('../../../src/lib/prisma.js', () => ({ prisma: db }));

import { Prisma } from '../../../src/generated/prisma/client.js';
import { totalProductMetrics, emptyProductMetrics } from '../../../src/modules/analytics-core/index.js';
import { ProductLeaderboardService } from '../../../src/modules/analytics/product-leaderboard/product-leaderboard.service.js';
import { buildProductEvidence } from '../../../src/modules/intelligence/metrics/intelligence.metrics.js';
import { afterAdsReasons, commerceFromAggregate } from '../../../src/modules/intelligence/product-ads/product-ads.helpers.js';
import { ShopifyReadRepository } from '../../../src/modules/shopify/read/shopify-read.repository.js';
import { allocation } from '../shopify/order/line-value.cases.js';

const NOW = new Date('2026-03-20T12:00:00.000Z');
const row = (productId: string, over: Record<string, unknown> = {}) => ({
  period: 'CURRENT', productId, orderCount: 1, soldUnits: 1, refundedUnits: 0, productRevenue: 100, refunds: 0, rawCogs: 40, costCoveredUnits: 1, costRelevantUnits: 1, factRevenueNet: 100, revenueUnknownLines: 0, unknownRevenueLines: 0, recalculatingLines: 0, discountNet: true, ...over,
});
const unreadable = { productRevenue: null, refunds: null, factRevenueNet: 0, revenueUnknownLines: 1, unknownRevenueLines: 1 };

function leaderboard(rows: unknown[], contributions = new Map<string, unknown>()) {
  const ids = [...new Set(rows.map((r) => (r as { productId: string }).productId))];
  const service = new ProductLeaderboardService(
    { getStoreContext: async () => ({ id: 's', currencyCode: 'EGP', ianaTimezone: 'UTC' }) } as never,
    { getProductEconomicsAggregates: async () => rows } as never,
    { getProductsByIds: async () => ids.map((id) => ({ id, title: id, tracksInventory: true, totalInventory: 5 })), getCatalogProductCount: async () => ids.length, listCatalogProductIds: async () => [], getProductImages: async () => new Map() } as never,
  );
  service.useEnrichment({ breakEven: { productContributions: async () => contributions as never }, stock: { read: async () => ({ products: new Map() }) } });
  return (limit = 10) => service.read('s', { days: 7, limit } as never, NOW);
}

describe('leaderboard with the switch on', () => {
  it('puts an unknown product last and totals every product of the filter, not only the rows sent', async () => {
    const read = leaderboard([row('small', { productRevenue: 30, factRevenueNet: 30 }), row('big'), row('mid', { productRevenue: 60, factRevenueNet: 60 })]);
    const result = await read(1);
    expect(result.items).toHaveLength(1);
    // 100 + 60 + 30.
    expect(result.totals).toMatchObject({ netProductRevenue: 190, reason: null, unknownRevenueLines: 0, recalculating: false });

    const unknown = await leaderboard([row('unread', unreadable), row('small', { productRevenue: 30, factRevenueNet: 30 }), row('big')])();
    expect(unknown.items.map((i) => i.product.id)).toEqual(['big', 'small', 'unread']);
    expect(unknown.totals).toMatchObject({ netProductRevenue: null, reason: 'UNREADABLE_LINES', unknownRevenueLines: 1, current: { netProductRevenue: null, contributionBeforeAds: null } });
  });

  it('keeps live revenue and withholds the profit while rows are rebuilt', async () => {
    const result = await leaderboard([row('p', { rawCogs: 0, costCoveredUnits: 0, factRevenueNet: 0, revenueUnknownLines: 1, recalculatingLines: 1 })])();
    expect(result.recalculating).toBe(true);
    expect(result.items[0]!.current).toMatchObject({ netProductRevenue: 100, contributionBeforeAds: null, marginPct: null, recalculating: true, unknownReasons: { cogs: 'RECALCULATING', contributionBeforeAds: 'RECALCULATING', marginPct: 'RECALCULATING' } });
    expect(result.totals).toMatchObject({ netProductRevenue: 100, reason: null, recalculating: true });
    expect(result.items[0]!.change).not.toHaveProperty('unknownRevenueLines');
  });

  it('says why a break-even ROAS is unknown', async () => {
    const contributions = new Map([['a', { contributionRatio: null, unknownReason: 'RECALCULATING' }], ['b', { contributionRatio: null, unknownReason: 'UNREADABLE_LINES' }], ['c', { contributionRatio: null, unknownReason: null }], ['d', { contributionRatio: 0.5, unknownReason: null }]]);
    const result = await leaderboard(['a', 'b', 'c', 'd'].map((id) => row(id)), contributions)();
    expect(Object.fromEntries(result.items.map((i) => [i.product.id, i.breakEvenRoas]))).toEqual({
      a: { value: null, reason: 'RECALCULATING' }, b: { value: null, reason: 'UNREADABLE_LINES' }, c: { value: null, reason: 'COST_OR_REVENUE_UNKNOWN' }, d: { value: 2, reason: null },
    });
  });
});

describe('store totals', () => {
  const product = { ...emptyProductMetrics(), orderCount: 1, soldUnits: 1, productRevenue: 100, netProductRevenue: 90, cogs: 40, costCoverage: 1, contributionBeforeAds: 50 };
  it('switch off: the earlier sum; switch on: the sum of the products', () => {
    // Off: 100 - 0 refunds = 100, less 40. On: the product's own net 90, less 40.
    expect(totalProductMetrics([product])).toMatchObject({ netProductRevenue: 100, contributionBeforeAds: 60 });
    expect(totalProductMetrics([product], { discountNet: true })).toMatchObject({ netProductRevenue: 90, contributionBeforeAds: 50 });
  });
  it('switch on: one unknown profit makes the total profit unknown', () => {
    expect(totalProductMetrics([product, { ...product, contributionBeforeAds: null, recalculating: true }], { discountNet: true })).toMatchObject({ contributionBeforeAds: null, recalculating: true, unknownReasons: { contributionBeforeAds: 'RECALCULATING' } });
  });
});

it('Product x Ads carries the reason to the profit after ads', () => {
  const commerce = commerceFromAggregate(row('p', unreadable) as never, true);
  expect(commerce).toMatchObject({ productRevenue: null, netProductRevenue: null, unknownRevenueLines: 1, unknownReasons: { netProductRevenue: 'UNREADABLE_LINES', contributionBeforeAds: 'UNREADABLE_LINES' } });
  expect(afterAdsReasons(commerce)).toEqual({ contributionAfterAds: 'UNREADABLE_LINES' });
  expect(afterAdsReasons(commerceFromAggregate(row('p') as never, true))).toEqual({});
  expect(commerceFromAggregate(undefined, false).unknownReasons).toEqual({});
});

it('Advisor evidence: one unreadable product leaves no product with a share of revenue', () => {
  const line = (id: string, allocations: unknown) => ({ id, productId: id, quantity: 1, currentQuantity: 1, originalTotal: '100', discountedTotal: '100', totalDiscount: '0', discountAllocations: allocations, discountNet: true, order: { currencyCode: 'EGP' }, product: { id, shopifyProductId: id, title: id }, refundLines: [] });
  const evidence = (second: unknown) => buildProductEvidence({ commerceRows: [line('a', [allocation('40.00')]), line('b', second)] as never, lineFacts: new Map(), inventoryRows: [], mappings: [], metaRows: [], storeCurrency: 'EGP', inventoryTrusted: false, windowDays: 7 }).products.map((p) => [p.revenue, p.netRevenue, p.revenueShare]);
  // 60 and 40 of 100.
  expect(evidence([allocation('60.00')])).toEqual([[60, 60, 0.6], [40, 40, 0.4]]);
  expect(evidence(null)).toEqual([[60, 60, null], [null, null, null]]);
});

describe('order detail', () => {
  const d = (value: string) => new Prisma.Decimal(value);
  const read = async (on: boolean, discountAllocations: unknown) => {
    db.storeFeatureFlag.findMany.mockResolvedValue(on ? [{ key: 'order-discount-net' }] : []);
    db.order.findFirst.mockResolvedValue({ currencyCode: 'EGP', refunds: [], lineItems: [{ originalUnitPrice: d('100'), originalTotal: d('200'), discountedTotal: d('200'), discountedUnitPriceAfterAllDiscounts: d('80'), totalDiscount: d('0'), discountAllocations }] });
    return (await new ShopifyReadRepository().getOrder('s', 'o'))!.lineItems[0]!;
  };
  it('always sends the net and the discount of a line, and keeps the raw Shopify fields', async () => {
    expect(await read(false, [allocation('40.00')])).toMatchObject({ originalTotal: '200', discountedTotal: '200', totalDiscount: '0', netTotal: '200', netDiscount: '0' });
    expect(await read(true, [allocation('40.00')])).toMatchObject({ originalTotal: '200', discountedTotal: '200', totalDiscount: '0', netTotal: '160', netDiscount: '40' });
    expect(await read(true, null)).toMatchObject({ discountedTotal: '200', netTotal: null, netDiscount: null });
    expect(await read(true, [allocation('40.00')])).not.toHaveProperty('netTax');
  });
  it('without the tax in prices: price - discount - tax = net, and nothing the rule alone reads is sent', async () => {
    const order = (taxLines: unknown) => {
      db.storeFeatureFlag.findMany.mockResolvedValue([{ key: 'order-discount-net' }, { key: 'sales-without-tax' }]);
      db.order.findFirst.mockResolvedValue({ currencyCode: 'EGP', taxesIncluded: true, _count: { refunds: 0 }, refunds: [], lineItems: [{ id: 'l', quantity: 2, currentQuantity: 2, originalTotal: d('228'), discountedTotal: d('228'), totalDiscount: d('0'), discountAllocations: [allocation('22.80')], taxLines, priceAfterDiscountsBeforeTax: d('180') }] });
      return new ShopifyReadRepository().getOrder('s', 'o');
    };
    const read = (await order([{ priceSet: { shopMoney: { amount: '25.20', currencyCode: 'EGP' } } }]))!;
    // 228 - 22.80 - 25.20 = 180.
    expect(read.lineItems[0]).toMatchObject({ originalTotal: '228', netDiscount: '22.8', netTax: '25.2', netTotal: '180' });
    for (const key of ['taxLines', 'priceAfterDiscountsBeforeTax']) expect(read.lineItems[0]).not.toHaveProperty(key);
    for (const key of ['taxesIncluded', '_count']) expect(read).not.toHaveProperty(key);
    expect((await order(null))!.lineItems[0]).toMatchObject({ netDiscount: '22.8', netTax: null, netTotal: null });
  });
});
