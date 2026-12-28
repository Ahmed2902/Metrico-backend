import { AppError } from '../../../errors/app-error.js';
import { courierSalesOf, type ReadCourierSales } from '../../../lib/closed-parcels.js';
import { resolveAnalyticsWindows } from '../../../lib/store-dates.js';
import {
  compareKnownFirst,
  emptyProductMetrics,
  soldEconomics,
  productMarginPct,
  withMargin,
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
import { logger } from '../../../lib/logger.js';
import { breakEvenRoas, filterCounts, matchesFilter, productAdvice, productTags, returnRatePct, type ProductFilter } from './product-status.js';
import { ProductLeaderboardReadRepository } from './product-leaderboard.read.repository.js';


/**
 * How the leaderboard is ordered. A product whose profit or margin is Unknown (a cost is missing) always comes after every
 * product whose figure is known, whichever way the list is sorted: Unknown is never treated as 0 or as the lowest margin.
 */
export const PRODUCT_LEADERBOARD_SORTS = ['REVENUE', 'CONTRIBUTION', 'MARGIN_LOW', 'MARGIN_HIGH'] as const;
export type ProductLeaderboardSort = (typeof PRODUCT_LEADERBOARD_SORTS)[number];

const SORT_METRIC: Record<ProductLeaderboardSort, string> = {
  REVENUE: 'NET_PRODUCT_REVENUE',
  CONTRIBUTION: 'CONTRIBUTION_BEFORE_ADS',
  MARGIN_LOW: 'MARGIN_PCT_ASCENDING',
  MARGIN_HIGH: 'MARGIN_PCT_DESCENDING',
};

/** What the list needs from other modules. Structural, so those modules are not imported here. */
export interface ProductEnrichment {
  breakEven: { productContributions(storeId: string): Promise<Map<string, { contributionRatio: number | null; adCost?: number; unknownReason?: 'RECALCULATING' | 'TAX_NOT_READ' | 'UNREADABLE_LINES' | null }>> };
  /** What the courier said about the orders, for a store whose sales count on delivery. Null for any other store. */
  courierSales?: ReadCourierSales;
  stock: { read(storeId: string, now: Date): Promise<{ products: Map<string, { state: 'KNOWN' | 'UNKNOWN'; reason: string | null; available: number | null; daysOfCover: number | null; atRisk: boolean }> }> };
}

export type ProductLeaderboardQuery = AnalyticsRangeQuery & { limit: number; sort?: ProductLeaderboardSort; filter?: ProductFilter; includeCatalog?: boolean; /** False leaves the pictures out, for a reader that shows none. */ images?: boolean };

type StoreContext = NonNullable<Awaited<ReturnType<AnalyticsRepository['getStoreContext']>>>;

function productMetrics(row: CommerceProductEconomicsAggregateRow): ProductMetrics {
  return {
    orderCount: row.orderCount,
    soldUnits: row.soldUnits,
    refundedUnits: row.refundedUnits,
    productRevenue: row.productRevenue,
    refunds: row.refunds,
    ...soldEconomics(row),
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

/** Shopify's own stock total for a product with no forecast (never sold, or no history): known units, no days of cover. */
function catalogStock(product: { tracksInventory: boolean; totalInventory: number | null } | undefined) {
  if (!product) return null;
  if (!product.tracksInventory) return { state: 'UNKNOWN' as const, reason: 'NOT_TRACKED', available: null, daysOfCover: null, atRisk: false };
  if (product.totalInventory === null) return null;
  return { state: 'KNOWN' as const, reason: 'CATALOG_TOTAL', available: product.totalInventory, daysOfCover: null, atRisk: false };
}

export class ProductLeaderboardService {
  constructor(
    private readonly analyticsRepository: AnalyticsRepository = new AnalyticsRepository(),
    private readonly commerceRepository: CommerceAnalyticsReadRepository =
      new CommerceAnalyticsReadRepository(),
    private readonly productRepository: ProductLeaderboardReadRepository =
      new ProductLeaderboardReadRepository(),
    private readonly freshen?: FreshenEconomics,
    private enrichment: ProductEnrichment | null = null,
  ) {}

  /**
   * Break-even ROAS and stock come from modules that depend on this one (ads, inventory), so the composition root hands them in
   * (src/routes.ts) instead of this module importing them. Without them those columns are Unknown with a reason.
   */
  useEnrichment(enrichment: ProductEnrichment) {
    this.enrichment = enrichment;
  }

  async read(storeId: string, query: ProductLeaderboardQuery, now = new Date()) {
    const store = await this.loadStore(storeId);
    const windows = resolveAnalyticsWindows(query, store.ianaTimezone, now);
    const courierSales = await courierSalesOf(this.enrichment?.courierSales, storeId, windows);
    // A parcel delivered in the window can be of an order from long before it.
    const oldest = [windows.comparison.instantFrom, courierSales?.current.oldest, courierSales?.comparison.oldest].reduce<Date>((min, d) => (d && d < min ? d : min), windows.comparison.instantFrom);
    await this.freshen?.(storeId, oldest, windows.current.instantTo);
    const rows = await this.commerceRepository.getProductEconomicsAggregates({
      storeId,
      courierSales,
      currency: store.currencyCode,
      currentFrom: windows.current.instantFrom,
      currentTo: windows.current.instantTo,
      comparisonFrom: windows.comparison.instantFrom,
      comparisonTo: windows.comparison.instantTo,
    });

    const current = metricsByProduct(rows, 'CURRENT');
    const comparison = metricsByProduct(rows, 'COMPARISON');
    // includeCatalog also lists products that sold nothing in either window (zero sales, known), so nothing is hidden.
    const catalogIds = query.includeCatalog ? await this.productRepository.listCatalogProductIds(storeId) : [];
    const candidateIds = [...new Set([...current.keys(), ...comparison.keys(), ...catalogIds])];
    const [products, catalogProducts] = await Promise.all([
      this.productRepository.getProductsByIds(storeId, candidateIds),
      this.productRepository.getCatalogProductCount(storeId),
    ]);
    const productById = new Map(products.map((product) => [product.id, product] as const));
    const sort = query.sort ?? 'REVENUE';
    const sortKey = (productId: string): number | null => {
      const metrics = current.get(productId) ?? emptyProductMetrics();
      if (sort === 'CONTRIBUTION') return metrics.contributionBeforeAds;
      if (sort === 'MARGIN_LOW' || sort === 'MARGIN_HIGH') {
        return productMarginPct(metrics.contributionBeforeAds, metrics.netProductRevenue);
      }
      return metrics.netProductRevenue;
    };
    const rankedIds = candidateIds
      .filter((productId) => productById.has(productId))
      .sort((leftId, rightId) => {
        const left = current.get(leftId) ?? emptyProductMetrics();
        const right = current.get(rightId) ?? emptyProductMetrics();
        const leftKey = sortKey(leftId);
        const rightKey = sortKey(rightId);
        // Unknown (null) goes after every known figure, in either direction.
        if (leftKey === null && rightKey !== null) return 1;
        if (leftKey !== null && rightKey === null) return -1;
        const byKey =
          leftKey === null || rightKey === null
            ? 0
            : sort === 'MARGIN_LOW'
              ? leftKey - rightKey
              : rightKey - leftKey;
        return (
          byKey ||
          compareKnownFirst(left.netProductRevenue, right.netProductRevenue) ||
          right.netUnits - left.netUnits ||
          right.orderCount - left.orderCount ||
          (productById.get(leftId)?.title ?? leftId).localeCompare(
            productById.get(rightId)?.title ?? rightId,
          )
        );
      });
    // Extra columns and quick filters (AHM-310). A read that fails leaves its columns Unknown; the list itself still answers.
    const [contributions, stocks] = await Promise.all([
      (this.enrichment ? this.enrichment.breakEven.productContributions(storeId) : Promise.resolve(null)).catch((err: unknown) => {
        logger.warn({ err, storeId }, 'Products list: break-even ROAS not read; it stays Unknown');
        return null;
      }),
      (this.enrichment ? this.enrichment.stock.read(storeId, now) : Promise.resolve(null)).catch((err: unknown) => {
        logger.warn({ err, storeId }, 'Products list: stock not read; it stays Unknown');
        return null;
      }),
    ]);
    const totalSold = rankedIds.reduce((sum, id) => sum + (current.get(id)?.soldUnits ?? 0), 0);
    const totalRefunded = rankedIds.reduce((sum, id) => sum + (current.get(id)?.refundedUnits ?? 0), 0);
    const storeReturnRate = returnRatePct(totalSold, totalRefunded);
    const extras = new Map(
      rankedIds.map((id) => {
        const metrics = current.get(id) ?? emptyProductMetrics();
        const forecast = stocks?.products.get(id) ?? null;
        // No trusted forecast (too few sales, for one) does not make the units unknown: Shopify states them.
        const counted = catalogStock(productById.get(id));
        const stockRow = forecast?.state === 'UNKNOWN' && counted?.state === 'KNOWN' ? null : forecast;
        const contribution = contributions?.get(id) ?? null;
        const tags = productTags(
          {
            soldUnits: metrics.soldUnits,
            refundedUnits: metrics.refundedUnits,
            comparisonSoldUnits: (comparison.get(id) ?? emptyProductMetrics()).soldUnits,
            stock: stockRow ? { available: stockRow.available, atRisk: stockRow.atRisk, state: stockRow.state } : catalogStock(productById.get(id)),
          },
          storeReturnRate,
        );
        return [
          id,
          {
            tags,
            returnRate: { value: returnRatePct(metrics.soldUnits, metrics.refundedUnits), basis: 'SHOPIFY_REFUNDS' as const, unitsSold: metrics.soldUnits, unitsRefunded: metrics.refundedUnits },
            breakEvenRoas: contribution
              ? { value: breakEvenRoas(contribution.contributionRatio, contribution.adCost), reason: contribution.contributionRatio === null ? (contribution.unknownReason ?? 'COST_OR_REVENUE_UNKNOWN') : contribution.contributionRatio <= 0 ? 'NO_POSITIVE_CONTRIBUTION' : null }
              : { value: null, reason: 'NOT_AVAILABLE' },
            stock: stockRow
              ? { state: stockRow.state, reason: stockRow.reason, available: stockRow.available, daysOfCover: stockRow.daysOfCover, atRisk: stockRow.atRisk }
              : catalogStock(productById.get(id)) ?? { state: 'UNKNOWN' as const, reason: stocks ? 'NO_FORECAST' : 'NOT_AVAILABLE', available: null, daysOfCover: null, atRisk: false },
            advice: productAdvice(tags),
          },
        ] as const;
      }),
    );
    const chips = filterCounts(rankedIds.map((id) => extras.get(id)!.tags));
    const filter = query.filter ?? 'ALL';
    const shownIds = rankedIds.filter((id) => matchesFilter(extras.get(id)!.tags, filter));
    const images = query.images === false ? new Map<string, string | null>() : await this.productRepository.getProductImages(storeId, shownIds.slice(0, query.limit));
    const unknownMarginProducts = rankedIds.filter(
      (productId) =>
        productMarginPct(
          (current.get(productId) ?? emptyProductMetrics()).contributionBeforeAds,
          (current.get(productId) ?? emptyProductMetrics()).netProductRevenue,
        ) === null,
    ).length;
    const rankedIdSet = new Set(rankedIds);
    const currentTotals = totalProductMetrics(
      [...current.entries()]
        .filter(([productId]) => rankedIdSet.has(productId))
        .map(([, metrics]) => metrics),
      { discountNet: rows[0]?.discountNet },
    );
    const comparisonTotals = totalProductMetrics(
      [...comparison.entries()]
        .filter(([productId]) => rankedIdSet.has(productId))
        .map(([, metrics]) => metrics),
      { discountNet: rows[0]?.discountNet },
    );

    // What the screen shows as the sum of its rows, over every product of the filter and not only the ones sent.
    const shown = shownIds.map((id) => current.get(id) ?? emptyProductMetrics());
    const shownRevenueUnknown = shown.some((metrics) => metrics.netProductRevenue === null);
    const shownTotals = {
      netProductRevenue: shownRevenueUnknown ? null : shown.reduce((sum, metrics) => sum + (metrics.netProductRevenue ?? 0), 0),
      reason: !shownRevenueUnknown ? null : shown.some((metrics) => metrics.unknownReasons.netProductRevenue === 'TAX_NOT_READ') ? ('TAX_NOT_READ' as const) : ('UNREADABLE_LINES' as const),
      unknownRevenueLines: shown.reduce((sum, metrics) => sum + metrics.unknownRevenueLines, 0),
      recalculating: shown.some((metrics) => metrics.recalculating),
    };

    return {
      window: windowResponse(windows),
      currency: store.currencyCode,
      /** Only with a courier: money, `netUnits` and profit are those of delivered orders, and each row has `delivery`. Units sold are what was ordered. */
      ...(courierSales ? { revenueBasis: 'DELIVERED' as const } : {}),
      methodology: 'SHOPIFY_PRODUCT_ORDER_COHORT_NET_OF_LINKED_REFUNDS',
      ranking: {
        scope: 'STORE_WIDE_WINDOW_ACTIVITY',
        metric: SORT_METRIC[sort],
        sort,
        limit: query.limit,
        windowActiveProducts: rankedIds.length,
        filter,
        chips,
        storeReturnRate: storeReturnRate,
        unknownMarginProducts,
        catalogProducts,
      },
      recalculating: rankedIds.some((id) => current.get(id)?.recalculating || comparison.get(id)?.recalculating),
      totals: {
        ...shownTotals,
        current: withMargin(currentTotals),
        comparison: withMargin(comparisonTotals),
        change: metricChanges(currentTotals, comparisonTotals),
      },
      items: shownIds.slice(0, query.limit).map((productId, index) => {
        const currentMetrics = current.get(productId) ?? emptyProductMetrics();
        const comparisonMetrics = comparison.get(productId) ?? emptyProductMetrics();
        return {
          rank: index + 1,
          product: { ...productById.get(productId)!, imageUrl: images.get(productId) ?? null },
          current: withMargin(currentMetrics),
          comparison: withMargin(comparisonMetrics),
          change: metricChanges(currentMetrics, comparisonMetrics),
          ...extras.get(productId)!,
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
