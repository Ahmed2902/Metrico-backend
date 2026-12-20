import { describe, expect, it, vi } from 'vitest';
import type { AnalyticsRepository } from '../../../../src/modules/analytics-core/read/meta-analytics.repository.js';
import type { CommerceAnalyticsReadRepository } from '../../../../src/modules/analytics-core/commerce/commerce-analytics.read.repository.js';
import type { ProductLeaderboardReadRepository } from '../../../../src/modules/analytics/product-leaderboard/product-leaderboard.read.repository.js';
import { ProductLeaderboardService } from '../../../../src/modules/analytics/product-leaderboard/product-leaderboard.service.js';

const storeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const productA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const productB = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const productC = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const deletedProduct = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

function analyticsRepository() {
  return {
    getStoreContext: vi.fn().mockResolvedValue({
      id: storeId,
      currencyCode: 'USD',
      ianaTimezone: 'UTC',
      inventoryIntelligenceMode: 'DISABLED',
      shopifyConnection: null,
      metaConnection: null,
    }),
  } as unknown as AnalyticsRepository;
}

function commerceRepository() {
  return {
    getProductEconomicsAggregates: vi.fn().mockResolvedValue([
      {
        period: 'CURRENT',
        productId: productA,
        orderCount: 2,
        soldUnits: 4,
        refundedUnits: 1,
        productRevenue: 120,
        refunds: 20,
        rawCogs: 40,
        costCoveredUnits: 3,
        costRelevantUnits: 3,
      },
      {
        period: 'CURRENT',
        productId: productB,
        orderCount: 3,
        soldUnits: 5,
        refundedUnits: 0,
        productRevenue: 300,
        refunds: 0,
        rawCogs: 100,
        costCoveredUnits: 5,
        costRelevantUnits: 5,
      },
      {
        period: 'COMPARISON',
        productId: productA,
        orderCount: 4,
        soldUnits: 8,
        refundedUnits: 0,
        productRevenue: 200,
        refunds: 0,
        rawCogs: 80,
        costCoveredUnits: 8,
        costRelevantUnits: 8,
      },
      {
        period: 'COMPARISON',
        productId: productB,
        orderCount: 1,
        soldUnits: 2,
        refundedUnits: 0,
        productRevenue: 100,
        refunds: 0,
        rawCogs: 40,
        costCoveredUnits: 2,
        costRelevantUnits: 2,
      },
      {
        period: 'COMPARISON',
        productId: productC,
        orderCount: 5,
        soldUnits: 10,
        refundedUnits: 0,
        productRevenue: 500,
        refunds: 0,
        rawCogs: 200,
        costCoveredUnits: 10,
        costRelevantUnits: 10,
      },
      {
        period: 'CURRENT',
        productId: deletedProduct,
        orderCount: 99,
        soldUnits: 99,
        refundedUnits: 0,
        productRevenue: 9999,
        refunds: 0,
        rawCogs: 1,
        costCoveredUnits: 99,
        costRelevantUnits: 99,
      },
    ]),
  } as unknown as CommerceAnalyticsReadRepository;
}

function productRepository() {
  return {
    getCatalogProductCount: vi.fn().mockResolvedValue(5),
    listCatalogProductIds: vi.fn().mockResolvedValue([]),
    getProductImages: vi.fn().mockResolvedValue(new Map([[productA, 'https://cdn.example/a.png']])),
    getProductsByIds: vi.fn().mockResolvedValue([
      {
        id: productA,
        shopifyProductId: 'gid://shopify/Product/A',
        title: 'Alpha',
        handle: 'alpha',
        productType: 'Shirts',
        vendor: 'Metrico',
        status: 'ACTIVE',
        tracksInventory: true,
        totalInventory: 20,
      },
      {
        id: productB,
        shopifyProductId: 'gid://shopify/Product/B',
        title: 'Beta',
        handle: 'beta',
        productType: 'Shirts',
        vendor: 'Metrico',
        status: 'ACTIVE',
        tracksInventory: true,
        totalInventory: 8,
      },
      {
        id: productC,
        shopifyProductId: 'gid://shopify/Product/C',
        title: 'Comparison only',
        handle: 'comparison-only',
        productType: 'Shirts',
        vendor: 'Metrico',
        status: 'ACTIVE',
        tracksInventory: true,
        totalInventory: 4,
      },
    ]),
  } as unknown as ProductLeaderboardReadRepository;
}

describe('ProductLeaderboardService', () => {
  it('ranks store-wide window activity by current net product revenue and excludes deleted catalog products', async () => {
    const analytics = analyticsRepository();
    const commerce = commerceRepository();
    const products = productRepository();
    const service = new ProductLeaderboardService(analytics, commerce, products);

    const result = await service.read(
      storeId,
      { from: '2026-08-20', to: '2026-09-18', days: 30, limit: 2 },
      new Date('2026-09-18T12:00:00.000Z'),
    );

    expect(commerce.getProductEconomicsAggregates).toHaveBeenCalledWith(
      expect.objectContaining({
        storeId,
        currency: 'USD',
      }),
    );
    expect(commerce.getProductEconomicsAggregates).not.toHaveBeenCalledWith(
      expect.objectContaining({ productIds: expect.anything() }),
    );
    expect(products.getProductsByIds).toHaveBeenCalledWith(
      storeId,
      expect.arrayContaining([productA, productB, productC, deletedProduct]),
    );
    expect(result.ranking).toEqual({
      scope: 'STORE_WIDE_WINDOW_ACTIVITY',
      metric: 'NET_PRODUCT_REVENUE',
      sort: 'REVENUE',
      limit: 2,
      windowActiveProducts: 3,
      filter: 'ALL',
      chips: { ALL: 3, SELLING: 2, STALLED: 1, LOW_STOCK: 0, HIGH_RETURN_RATE: 0, NO_SALES: 0 },
      storeReturnRate: 11.1,
      unknownMarginProducts: 3,
      catalogProducts: 5,
    });
    expect(result.items.map((item) => [item.rank, item.product.id])).toEqual([
      [1, productB],
      [2, productA],
    ]);
    expect(result.totals.current.netProductRevenue).toBe(400);
    expect(result.totals.current.netUnits).toBe(8);
    expect(result.totals.comparison.netProductRevenue).toBe(800);
  });
});


describe('ProductLeaderboardService sort and margin (AHM-267)', () => {
  const row = (productId: string, revenue: number, cogs: number, covered: number, relevant = 2) => ({
    period: 'CURRENT',
    productId,
    orderCount: 2,
    soldUnits: relevant,
    refundedUnits: 0,
    productRevenue: revenue,
    refunds: 0,
    rawCogs: cogs,
    costCoveredUnits: covered,
    costRelevantUnits: relevant,
    factRevenueNet: revenue,
    revenueUnknownLines: 0,
  });
  const run = async (sort?: 'REVENUE' | 'CONTRIBUTION' | 'MARGIN_LOW' | 'MARGIN_HIGH') => {
    // Alpha: 40% margin. Beta: loses money (-20%). Comparison-only product has no cost, so its margin is Unknown.
    const commerce = {
      getProductEconomicsAggregates: vi.fn().mockResolvedValue([
        row(productA, 1000, 600, 2),
        row(productB, 500, 600, 2),
        row(productC, 5000, 0, 0),
      ]),
    } as unknown as CommerceAnalyticsReadRepository;
    const service = new ProductLeaderboardService(analyticsRepository(), commerce, productRepository());
    return service.read(storeId, { from: '2026-08-20', to: '2026-09-18', days: 30, limit: 10, sort }, new Date('2026-09-18T12:00:00.000Z'));
  };
  const titles = (result: Awaited<ReturnType<typeof run>>) => result.items.map((item) => item.product.title);

  it('ranks by revenue by default and puts the margin beside each product', async () => {
    const result = await run();
    expect(titles(result)).toEqual(['Comparison only', 'Alpha', 'Beta']);
    expect(result.items.map((item) => item.current.marginPct)).toEqual([null, 40, -20]);
    expect(result.ranking).toMatchObject({ metric: 'NET_PRODUCT_REVENUE', sort: 'REVENUE', unknownMarginProducts: 1 });
  });

  it('lists catalog products that sold nothing, with zero sales and the NO_SALES tag, only with includeCatalog', async () => {
    const neverSold = '55555555-5555-4555-8555-555555555555';
    const products = productRepository() as unknown as { listCatalogProductIds: ReturnType<typeof vi.fn>; getProductsByIds: ReturnType<typeof vi.fn> };
    products.listCatalogProductIds.mockResolvedValue([productA, neverSold]);
    const base = await products.getProductsByIds();
    products.getProductsByIds.mockResolvedValue([
      ...base,
      { id: neverSold, shopifyProductId: 'gid://shopify/Product/N', title: 'Never sold', handle: 'never-sold', productType: 'Shirts', vendor: 'Metrico', status: 'ACTIVE', tracksInventory: true, totalInventory: 7 },
    ]);
    const service = new ProductLeaderboardService(analyticsRepository(), commerceRepository(), products as unknown as ProductLeaderboardReadRepository);
    const query = { from: '2026-08-20', to: '2026-09-18', days: 30, limit: 10 };
    const without = await service.read(storeId, query, new Date('2026-09-18T12:00:00.000Z'));
    expect(without.items.map((item) => item.product.title)).not.toContain('Never sold');
    const withCatalog = await service.read(storeId, { ...query, includeCatalog: true }, new Date('2026-09-18T12:00:00.000Z'));
    const item = withCatalog.items.find((entry) => entry.product.title === 'Never sold');
    expect(item?.tags).toEqual(['NO_SALES']);
    expect(item?.current.netProductRevenue).toBe(0);
    // Shopify's own stock total answers when no forecast exists; no sales window means no days of cover.
    expect(item?.stock).toMatchObject({ state: 'KNOWN', available: 7, daysOfCover: null });
    expect(withCatalog.ranking.chips.NO_SALES).toBe(1);
    expect(withCatalog.ranking.chips.ALL).toBe(without.ranking.chips.ALL + 1);
  });

  it('lists the lowest margin first and leaves an Unknown margin last, not first', async () => {
    const result = await run('MARGIN_LOW');
    expect(titles(result)).toEqual(['Beta', 'Alpha', 'Comparison only']);
    expect(result.ranking.metric).toBe('MARGIN_PCT_ASCENDING');
  });

  it('lists the highest margin first and still leaves an Unknown margin last', async () => {
    expect(titles(await run('MARGIN_HIGH'))).toEqual(['Alpha', 'Beta', 'Comparison only']);
  });

  it('sorts by contribution with Unknown last', async () => {
    const result = await run('CONTRIBUTION');
    expect(titles(result)).toEqual(['Alpha', 'Beta', 'Comparison only']);
    expect(result.items.map((item) => item.current.contributionBeforeAds)).toEqual([400, -100, null]);
  });

  it('does not turn the margin into a period-over-period change', async () => {
    const result = await run();
    expect(result.items[0]?.change).not.toHaveProperty('marginPct');
  });
});
