import { AppError } from '../../../errors/app-error.js';
import { resolveAnalyticsWindows } from '../../../lib/store-dates.js';
import {
  emptyProductMetrics,
  productEconomics,
  metricChanges,
  totalProductMetrics,
  type ProductMetrics,
} from '../../analytics-core/index.js';
import { AnalyticsRepository } from '../../analytics-core/index.js';
import type { AnalyticsRangeQuery } from '../../analytics-core/index.js';
import { windowResponse } from '../../analytics-core/index.js';
import {
  CommerceAnalyticsReadRepository,
  type CommerceProductEconomicsAggregateRow,
} from '../../analytics-core/index.js';
import type { FreshenEconomics } from '../../analytics-core/index.js';
import { orderLineEconomicsService } from '../../costs/index.js';
import { ProductLeaderboardReadRepository } from './product-leaderboard.read.repository.js';


export type ProductLeaderboardQuery = AnalyticsRangeQuery & { limit: number };

type StoreContext = NonNullable<Awaited<ReturnType<AnalyticsRepository['getStoreContext']>>>;

function productMetrics(row: CommerceProductEconomicsAggregateRow): ProductMetrics {
  const { netProductRevenue, cogs, costCoverage, contributionBeforeAds } = productEconomics(row);

  return {
    orderCount: row.orderCount,
    soldUnits: row.soldUnits,
    refundedUnits: row.refundedUnits,
    netUnits: Math.max(0, row.soldUnits - row.refundedUnits),
    productRevenue: row.productRevenue,
    refunds: row.refunds,
    netProductRevenue,
    cogs,
    costCoverage,
    contributionBeforeAds,
  };
}

function metricsByProduct(
  rows: CommerceProductEconomicsAggregateRow[],
  period: 'CURRENT' | 'COMPARISON',
) {
  return new Map(
    rows
      .filter((row) => row.period === period)
      .map((row) => [row.productId, productMetrics(row)] as const),
  );
}

export class ProductLeaderboardService {
  constructor(
    private readonly analyticsRepository: AnalyticsRepository = new AnalyticsRepository(),
    private readonly commerceRepository: CommerceAnalyticsReadRepository =
      new CommerceAnalyticsReadRepository(),
    private readonly productRepository: ProductLeaderboardReadRepository =
      new ProductLeaderboardReadRepository(),
    private readonly freshen?: FreshenEconomics,
  ) {}

  async read(storeId: string, query: ProductLeaderboardQuery, now = new Date()) {
    const store = await this.loadStore(storeId);
    const windows = resolveAnalyticsWindows(query, store.ianaTimezone, now);
    await this.freshen?.(storeId, windows.comparison.instantFrom, windows.current.instantTo);
    const rows = await this.commerceRepository.getProductEconomicsAggregates({
      storeId,
      currency: store.currencyCode,
      currentFrom: windows.current.instantFrom,
      currentTo: windows.current.instantTo,
      comparisonFrom: windows.comparison.instantFrom,
      comparisonTo: windows.comparison.instantTo,
    });

    const current = metricsByProduct(rows, 'CURRENT');
    const comparison = metricsByProduct(rows, 'COMPARISON');
    const candidateIds = [...new Set([...current.keys(), ...comparison.keys()])];
    const [products, catalogProducts] = await Promise.all([
      this.productRepository.getProductsByIds(storeId, candidateIds),
      this.productRepository.getCatalogProductCount(storeId),
    ]);
    const productById = new Map(products.map((product) => [product.id, product] as const));
    const rankedIds = candidateIds
      .filter((productId) => productById.has(productId))
      .sort((leftId, rightId) => {
        const left = current.get(leftId) ?? emptyProductMetrics();
        const right = current.get(rightId) ?? emptyProductMetrics();
        return (
          right.netProductRevenue - left.netProductRevenue ||
          right.netUnits - left.netUnits ||
          right.orderCount - left.orderCount ||
          (productById.get(leftId)?.title ?? leftId).localeCompare(
            productById.get(rightId)?.title ?? rightId,
          )
        );
      });
    const rankedIdSet = new Set(rankedIds);
    const currentTotals = totalProductMetrics(
      [...current.entries()]
        .filter(([productId]) => rankedIdSet.has(productId))
        .map(([, metrics]) => metrics),
    );
    const comparisonTotals = totalProductMetrics(
      [...comparison.entries()]
        .filter(([productId]) => rankedIdSet.has(productId))
        .map(([, metrics]) => metrics),
    );

    return {
      window: windowResponse(windows),
      currency: store.currencyCode,
      methodology: 'SHOPIFY_PRODUCT_ORDER_COHORT_NET_OF_LINKED_REFUNDS',
      ranking: {
        scope: 'STORE_WIDE_WINDOW_ACTIVITY',
        metric: 'NET_PRODUCT_REVENUE',
        limit: query.limit,
        windowActiveProducts: rankedIds.length,
        catalogProducts,
      },
      totals: {
        current: currentTotals,
        comparison: comparisonTotals,
        change: metricChanges(currentTotals, comparisonTotals),
      },
      items: rankedIds.slice(0, query.limit).map((productId, index) => {
        const currentMetrics = current.get(productId) ?? emptyProductMetrics();
        const comparisonMetrics = comparison.get(productId) ?? emptyProductMetrics();
        return {
          rank: index + 1,
          product: productById.get(productId)!,
          current: currentMetrics,
          comparison: comparisonMetrics,
          change: metricChanges(currentMetrics, comparisonMetrics),
        };
      }),
    };
  }

  private async loadStore(storeId: string): Promise<StoreContext> {
    const store = await this.analyticsRepository.getStoreContext(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return store;
  }
}

export const productLeaderboardService = new ProductLeaderboardService(
  undefined,
  undefined,
  undefined,
  (storeId, from, to) => orderLineEconomicsService.ensureWindow(storeId, from, to),
);
