import { lineSales } from '../../shopify/index.js';
import { productEconomics, withMargin } from '../metrics/product-contribution.js';
import { readLineEconomicsFacts } from '../read/line-economics.read.repository.js';
import { AppError } from '../../../errors/app-error.js';
import { storeDate } from '../../../lib/store-dates.js';
import {
  aggregateOrders,
  aggregateProducts,
  aggregateVariantUnits,
  commerceRowDate,
  compareKnownFirst,
  emptyProductMetrics,
  metricChanges,
  orderDate,
  totalProductMetrics,
  type CommerceMetrics,
  type OrderTotals,
  type ProductMetrics,
} from '../metrics/analytics.metrics.js';
import type { AnalyticsRepository } from '../read/meta-analytics.repository.js';
import type {
  CommerceAnalyticsReadRepository,
  CommerceCustomerSegment,
  CommerceOrderAggregateRow,
  CommerceOrderPeriod,
  CommerceProductEconomicsAggregateRow,
} from './commerce-analytics.read.repository.js';
import { sumOrderSales, type OrderSalesRow } from '../metrics/order-sales.js';
import { pagination, splitCommerce, splitOrders, windowResponse } from '../metrics/analytics.shared.js';
import type { AnalyticsWindows } from '../metrics/analytics.shared.js';

type StoreContext = NonNullable<Awaited<ReturnType<AnalyticsRepository['getStoreContext']>>>;
type OrderRow = Awaited<ReturnType<AnalyticsRepository['getOrders']>>[number];
type CommerceRow = Awaited<ReturnType<AnalyticsRepository['getCommerceRows']>>[number];


interface LineMetrics {
  orderCount: number;
  soldUnits: number;
  refundedUnits: number;
  netUnits: number;
  /** The three amounts are null together when `unknownRevenueLines` is above 0. */
  productRevenue: number | null;
  refunds: number | null;
  netProductRevenue: number | null;
  unknownRevenueLines: number;
}

function lineMetrics(rows: CommerceRow[], currency: string): LineMetrics {
  const orders = new Set<string>();
  let soldUnits = 0;
  let refundedUnits = 0;
  let productRevenue = 0;
  let refunds = 0;
  let unknownRevenueLines = 0;

  for (const row of rows) {
    if (row.order.currencyCode !== currency) continue;
    orders.add(row.order.id);
    soldUnits += row.quantity;
    const sales = lineSales({ ...row, currentQuantity: row.currentQuantity ?? row.quantity });
    refundedUnits += sales.units;
    if (sales.productRevenue === null || sales.refunds === null) unknownRevenueLines += 1;
    else {
      productRevenue += sales.productRevenue;
      refunds += sales.refunds;
    }
  }

  return {
    orderCount: orders.size,
    soldUnits,
    refundedUnits,
    netUnits: Math.max(0, soldUnits - refundedUnits),
    productRevenue: unknownRevenueLines > 0 ? null : productRevenue,
    refunds: unknownRevenueLines > 0 ? null : refunds,
    netProductRevenue: unknownRevenueLines > 0 ? null : Math.max(0, productRevenue - refunds),
    unknownRevenueLines,
  };
}

function dailyProduct(rows: CommerceRow[], currency: string) {
  const groups = new Map<string, CommerceRow[]>();
  for (const row of rows) {
    if (row.order.currencyCode !== currency) continue;
    const key = commerceRowDate(row).toISOString().slice(0, 10);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }

  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([date, values]) => ({ date, ...lineMetrics(values, currency) }));
}

function customerSegment(row: OrderRow): 'NEW' | 'RETURNING' | 'UNKNOWN' {
  if (!row.customerJourneyReady || row.customerOrderIndex === null) return 'UNKNOWN';
  if (row.customerOrderIndex === 1) return 'NEW';
  return row.customerOrderIndex > 1 ? 'RETURNING' : 'UNKNOWN';
}

function aggregateOrderFacts(
  rows: CommerceOrderAggregateRow[],
  period: CommerceOrderPeriod,
  segment?: CommerceCustomerSegment,
): OrderTotals {
  const scoped = rows.filter(
    (row) => row.period === period && (segment === undefined || row.segment === segment),
  );
  const orders = scoped.reduce((sum, row) => sum + row.orders, 0);
  const units = scoped.reduce((sum, row) => sum + row.units, 0);
  const orderValue = scoped.reduce((sum, row) => sum + row.orderValue, 0);
  const refunds = scoped.reduce((sum, row) => sum + row.refunds, 0);
  const discounts = scoped.reduce((sum, row) => sum + row.discounts, 0);
  const segmentOrders = (kind: CommerceCustomerSegment) =>
    scoped.filter((row) => row.segment === kind).reduce((sum, row) => sum + row.orders, 0);

  return {
    orders,
    units,
    orderValue,
    refunds,
    netOrderValue: orderValue,
    discounts,
    newOrders: segmentOrders('NEW'),
    returningOrders: segmentOrders('RETURNING'),
    unknownCustomerOrders: segmentOrders('UNKNOWN'),
  };
}

function productMetricsFromAggregate(row: CommerceProductEconomicsAggregateRow): ProductMetrics {
  return {
    orderCount: row.orderCount,
    soldUnits: row.soldUnits,
    refundedUnits: row.refundedUnits,
    netUnits: Math.max(0, row.soldUnits - row.refundedUnits),
    productRevenue: row.productRevenue,
    refunds: row.refunds,
    ...productEconomics(row),
  };
}

function productMetricsByPeriod(
  rows: CommerceProductEconomicsAggregateRow[],
  period: CommerceOrderPeriod,
): Map<string, ProductMetrics> {
  return new Map(
    rows
      .filter((row) => row.period === period)
      .map((row) => [row.productId, productMetricsFromAggregate(row)] as const),
  );
}

/** True when any product of the answer waits for its stored rows, in either period. */
const anyRecalculating = (...periods: Map<string, ProductMetrics>[]) => periods.some((period) => [...period.values()].some((metrics) => metrics.recalculating));

/** Order totals with what those orders sold beside them. */
const withSales = (totals: OrderTotals, sales: OrderSalesRow[], period: CommerceOrderPeriod, segment?: CommerceCustomerSegment): CommerceMetrics => ({
  ...totals,
  ...sumOrderSales(sales.filter((row) => row.period === period && (segment === undefined || row.segment === segment))),
});

export type FreshenEconomics = (storeId: string, from: Date, to: Date) => Promise<unknown>;

export class CommerceAnalyticsService {
  constructor(
    private readonly repository: AnalyticsRepository,
    private readonly readRepository?: CommerceAnalyticsReadRepository,
    /** Brings the canonical line rows of a report window up to date (bounded), so a fresh order or cost edit shows at once. */
    private readonly freshen?: FreshenEconomics,
  ) {}

  private async freshenWindow(store: StoreContext, windows: AnalyticsWindows) {
    await this.freshen?.(store.id, windows.comparison.instantFrom, windows.current.instantTo);
  }

  private orderAggregateInput(store: StoreContext, windows: AnalyticsWindows) {
    return {
      storeId: store.id,
      currency: store.currencyCode,
      currentFrom: windows.current.instantFrom,
      currentTo: windows.current.instantTo,
      comparisonFrom: windows.comparison.instantFrom,
      comparisonTo: windows.comparison.instantTo,
    };
  }

  private orderSales(store: StoreContext, windows: AnalyticsWindows) {
    return this.repository.getOrderSales({ ...this.orderAggregateInput(store, windows), timeZone: store.ianaTimezone });
  }

  async summary(store: StoreContext, windows: AnalyticsWindows) {
    if (this.readRepository) {
      const [rows, sales] = await Promise.all([this.readRepository.getOrderAggregates(this.orderAggregateInput(store, windows)), this.orderSales(store, windows)]);
      const current = withSales(aggregateOrderFacts(rows, 'CURRENT'), sales, 'CURRENT');
      const comparison = withSales(aggregateOrderFacts(rows, 'COMPARISON'), sales, 'COMPARISON');
      return {
        current,
        comparison,
        change: metricChanges(current, comparison),
      };
    }

    const rows = await this.repository.getOrders(
      store.id,
      windows.comparison.instantFrom,
      windows.current.instantTo,
    );
    const sales = await this.orderSales(store, windows);
    const split = splitOrders(rows, windows, orderDate);
    const current = withSales(aggregateOrders(split.current, store.currencyCode), sales, 'CURRENT');
    const comparison = withSales(aggregateOrders(split.comparison, store.currencyCode), sales, 'COMPARISON');

    return {
      current,
      comparison,
      change: metricChanges(current, comparison),
    };
  }

  async products(
    store: StoreContext,
    windows: AnalyticsWindows,
    pageNumber: number,
    limit: number,
    filters?: { collectionId?: string; search?: string; status?: 'ACTIVE' | 'DRAFT' | 'ARCHIVED' },
  ) {
    const page = await this.repository.getProductsPage(store.id, pageNumber, limit, filters);
    const productIds = page.items.map((product) => product.id);
    if (productIds.length === 0) {
      return {
        window: windowResponse(windows),
        currency: store.currencyCode,
        methodology: 'SHOPIFY_PRODUCT_ORDER_COHORT_NET_OF_LINKED_REFUNDS',
        pagination: pagination(pageNumber, limit, page.total),
        recalculating: false,
        items: [],
      };
    }

    await this.freshenWindow(store, windows);
    if (this.readRepository) {
      const aggregateRows = await this.readRepository.getProductEconomicsAggregates({
        ...this.orderAggregateInput(store, windows),
        productIds,
      });
      const current = productMetricsByPeriod(aggregateRows, 'CURRENT');
      const comparison = productMetricsByPeriod(aggregateRows, 'COMPARISON');

      return {
        window: windowResponse(windows),
        currency: store.currencyCode,
        methodology: 'SHOPIFY_PRODUCT_ORDER_COHORT_NET_OF_LINKED_REFUNDS',
        pagination: pagination(pageNumber, limit, page.total),
        recalculating: anyRecalculating(current, comparison),
        items: page.items.map((product) => {
          const currentMetrics = current.get(product.id) ?? emptyProductMetrics();
          const comparisonMetrics = comparison.get(product.id) ?? emptyProductMetrics();
          return {
            product,
            current: withMargin(currentMetrics),
            comparison: withMargin(comparisonMetrics),
            change: metricChanges(currentMetrics, comparisonMetrics),
          };
        }),
      };
    }

    const rows = await this.repository.getCommerceRows(
      store.id,
      windows.comparison.instantFrom,
      windows.current.instantTo,
      productIds,
    );
    const costs = await this.costsForRows(store.id, rows);
    const split = splitCommerce(rows, windows, commerceRowDate);
    const current = aggregateProducts(split.current, costs, store.currencyCode);
    const comparison = aggregateProducts(split.comparison, costs, store.currencyCode);

    return {
      window: windowResponse(windows),
      currency: store.currencyCode,
      methodology: 'SHOPIFY_PRODUCT_ORDER_COHORT_NET_OF_LINKED_REFUNDS',
      pagination: pagination(pageNumber, limit, page.total),
      recalculating: anyRecalculating(current, comparison),
      items: page.items.map((product) => {
        const currentMetrics = current.get(product.id) ?? emptyProductMetrics();
        const comparisonMetrics = comparison.get(product.id) ?? emptyProductMetrics();
        return {
          product,
          current: withMargin(currentMetrics),
          comparison: withMargin(comparisonMetrics),
          change: metricChanges(currentMetrics, comparisonMetrics),
        };
      }),
    };
  }

  async product(store: StoreContext, windows: AnalyticsWindows, productId: string) {
    await this.freshenWindow(store, windows);
    const product = await this.repository.getProduct(store.id, productId);
    if (!product) throw new AppError('Product not found', 404, 'PRODUCT_NOT_FOUND');

    const rows = await this.repository.getCommerceRows(
      store.id,
      windows.comparison.instantFrom,
      windows.current.instantTo,
      [productId],
    );
    const costs = await this.costsForRows(store.id, rows);
    const split = splitCommerce(rows, windows, commerceRowDate);
    const current =
      aggregateProducts(split.current, costs, store.currencyCode).get(productId) ??
      emptyProductMetrics();
    const comparison =
      aggregateProducts(split.comparison, costs, store.currencyCode).get(productId) ??
      emptyProductMetrics();

    return {
      window: windowResponse(windows),
      currency: store.currencyCode,
      methodology: 'SHOPIFY_PRODUCT_ORDER_COHORT_NET_OF_LINKED_REFUNDS',
      product: {
        ...product,
        collections: product.collections.map((item) => item.collection),
      },
      recalculating: current.recalculating || comparison.recalculating,
      current: withMargin(current),
      comparison: withMargin(comparison),
      change: metricChanges(current, comparison),
      daily: dailyProduct(split.current, store.currencyCode),
    };
  }

  async collectionPerformance(
    store: StoreContext,
    windows: AnalyticsWindows,
    collectionId: string,
  ) {
    const collection = await this.repository.getCollection(store.id, collectionId);
    if (!collection) throw new AppError('Collection not found', 404, 'COLLECTION_NOT_FOUND');
    const ids = collection.products.map((item) => item.productId);
    const rows = ids.length
      ? await this.repository.getCommerceRows(
          store.id,
          windows.comparison.instantFrom,
          windows.current.instantTo,
          ids,
        )
      : [];
    const split = splitCommerce(rows, windows, commerceRowDate);
    const current = lineMetrics(split.current, store.currencyCode);
    const comparison = lineMetrics(split.comparison, store.currencyCode);
    const days = new Map<string, CommerceRow[]>();
    const products = new Map<string, CommerceRow[]>();
    for (const row of split.current) {
      if (row.order.currencyCode !== store.currencyCode) continue;
      const date = storeDate(commerceRowDate(row), store.ianaTimezone);
      const dayRows = days.get(date) ?? [];
      dayRows.push(row);
      days.set(date, dayRows);
      if (row.productId && row.product) {
        const productRows = products.get(row.productId) ?? [];
        productRows.push(row);
        products.set(row.productId, productRows);
      }
    }
    return {
      window: windowResponse(windows),
      currency: store.currencyCode,
      methodology: 'SHOPIFY_ORDER_COHORT_WITH_CURRENT_COLLECTION_MEMBERSHIP',
      membershipSnapshot: 'CURRENT' as const,
      collection: { id: collection.id, title: collection.title },
      current,
      comparison,
      change: metricChanges(current, comparison),
      daily: [...days]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, values]) => ({ date, ...lineMetrics(values, store.currencyCode) })),
      topProducts: [...products]
        .map(([id, values]) => {
          const metrics = lineMetrics(values, store.currencyCode);
          return {
            product: { id, title: values[0]!.product!.title },
            orderCount: metrics.orderCount,
            netUnits: metrics.netUnits,
            netRevenue: metrics.netProductRevenue,
            unknownRevenueLines: metrics.unknownRevenueLines,
          };
        })
        .sort((a, b) => compareKnownFirst(a.netRevenue, b.netRevenue) || a.product.id.localeCompare(b.product.id))
        .slice(0, 10),
    };
  }

  async collections(
    store: StoreContext,
    windows: AnalyticsWindows,
    pageNumber: number,
    limit: number,
  ) {
    const page = await this.repository.getCollectionsPage(store.id, pageNumber, limit);
    const productIds = [
      ...new Set(
        page.items.flatMap((collection) => collection.products.map((item) => item.productId)),
      ),
    ];
    const rows =
      productIds.length === 0
        ? []
        : await this.repository.getCommerceRows(
            store.id,
            windows.comparison.instantFrom,
            windows.current.instantTo,
            productIds,
          );
    const split = splitCommerce(rows, windows, commerceRowDate);

    return {
      window: windowResponse(windows),
      currency: store.currencyCode,
      methodology: 'SHOPIFY_ORDER_COHORT_WITH_CURRENT_COLLECTION_MEMBERSHIP',
      membershipSnapshot: 'CURRENT',
      pagination: pagination(pageNumber, limit, page.total),
      items: page.items.map((collection) => {
        const ids = new Set(collection.products.map((item) => item.productId));
        const current = lineMetrics(
          split.current.filter((row) => Boolean(row.productId && ids.has(row.productId))),
          store.currencyCode,
        );
        const comparison = lineMetrics(
          split.comparison.filter((row) => Boolean(row.productId && ids.has(row.productId))),
          store.currencyCode,
        );
        return {
          collection: {
            id: collection.id,
            shopifyCollectionId: collection.shopifyCollectionId,
            title: collection.title,
            handle: collection.handle,
            imageUrl: collection.imageUrl,
            productCount: collection.products.length,
          },
          current,
          comparison,
          change: metricChanges(current, comparison),
        };
      }),
    };
  }

  async customers(store: StoreContext, windows: AnalyticsWindows) {
    if (this.readRepository) {
      const [rows, sales] = await Promise.all([this.readRepository.getOrderAggregates(this.orderAggregateInput(store, windows)), this.orderSales(store, windows)]);
      const current = withSales(aggregateOrderFacts(rows, 'CURRENT'), sales, 'CURRENT');
      const comparison = withSales(aggregateOrderFacts(rows, 'COMPARISON'), sales, 'COMPARISON');
      const currentKnown = current.newOrders + current.returningOrders;
      const comparisonKnown = comparison.newOrders + comparison.returningOrders;
      const segmentPair = (kind: CommerceCustomerSegment) => {
        const segmentCurrent = withSales(aggregateOrderFacts(rows, 'CURRENT', kind), sales, 'CURRENT', kind);
        const segmentComparison = withSales(aggregateOrderFacts(rows, 'COMPARISON', kind), sales, 'COMPARISON', kind);
        return {
          current: segmentCurrent,
          comparison: segmentComparison,
          change: metricChanges(segmentCurrent, segmentComparison),
        };
      };

      return {
        window: windowResponse(windows),
        currency: store.currencyCode,
        methodology: 'ORDER_CLASSIFICATION_WITHOUT_CUSTOMER_PII',
        coverage: {
          current: current.orders > 0 ? currentKnown / current.orders : 0,
          comparison: comparison.orders > 0 ? comparisonKnown / comparison.orders : 0,
        },
        total: {
          current,
          comparison,
          change: metricChanges(current, comparison),
        },
        segments: {
          new: segmentPair('NEW'),
          returning: segmentPair('RETURNING'),
          unknown: segmentPair('UNKNOWN'),
        },
      };
    }

    const rows = await this.repository.getOrders(
      store.id,
      windows.comparison.instantFrom,
      windows.current.instantTo,
    );
    const split = splitOrders(rows, windows, orderDate);
    const sales = await this.orderSales(store, windows);
    const segment = (values: OrderRow[], period: CommerceOrderPeriod, kind: CommerceCustomerSegment) =>
      withSales(aggregateOrders(values.filter((row) => customerSegment(row) === kind), store.currencyCode), sales, period, kind);
    const current = withSales(aggregateOrders(split.current, store.currencyCode), sales, 'CURRENT');
    const comparison = withSales(aggregateOrders(split.comparison, store.currencyCode), sales, 'COMPARISON');
    const currentKnown = current.newOrders + current.returningOrders;
    const comparisonKnown = comparison.newOrders + comparison.returningOrders;
    const segmentPair = (kind: 'NEW' | 'RETURNING' | 'UNKNOWN') => {
      const segmentCurrent = segment(split.current, 'CURRENT', kind);
      const segmentComparison = segment(split.comparison, 'COMPARISON', kind);
      return {
        current: segmentCurrent,
        comparison: segmentComparison,
        change: metricChanges(segmentCurrent, segmentComparison),
      };
    };

    return {
      window: windowResponse(windows),
      currency: store.currencyCode,
      methodology: 'ORDER_CLASSIFICATION_WITHOUT_CUSTOMER_PII',
      coverage: {
        current: current.orders > 0 ? currentKnown / current.orders : 0,
        comparison: comparison.orders > 0 ? comparisonKnown / comparison.orders : 0,
      },
      total: {
        current,
        comparison,
        change: metricChanges(current, comparison),
      },
      segments: {
        new: segmentPair('NEW'),
        returning: segmentPair('RETURNING'),
        unknown: segmentPair('UNKNOWN'),
      },
    };
  }

  async profitabilityBase(store: StoreContext, windows: AnalyticsWindows) {
    await this.freshenWindow(store, windows);
    if (this.readRepository) {
      const rows = await this.readRepository.getProductEconomicsAggregates(
        this.orderAggregateInput(store, windows),
      );
      const forPeriod = (period: CommerceOrderPeriod) =>
        rows.filter((row) => row.period === period).map(productMetricsFromAggregate);
      return {
        current: totalProductMetrics(forPeriod('CURRENT'), { discountNet: rows[0]?.discountNet }),
        comparison: totalProductMetrics(forPeriod('COMPARISON'), { discountNet: rows[0]?.discountNet }),
      };
    }

    const rows = await this.repository.getCommerceRows(
      store.id,
      windows.comparison.instantFrom,
      windows.current.instantTo,
    );
    const costs = await this.costsForRows(store.id, rows);
    const split = splitCommerce(rows, windows, commerceRowDate);
    const current = totalProductMetrics(
      aggregateProducts(split.current, costs, store.currencyCode).values(),
      { discountNet: rows[0]?.discountNet },
    );
    const comparison = totalProductMetrics(
      aggregateProducts(split.comparison, costs, store.currencyCode).values(),
      { discountNet: rows[0]?.discountNet },
    );
    return { current, comparison };
  }

  async inventory(
    store: StoreContext,
    windows: AnalyticsWindows,
    pageNumber: number,
    limit: number,
  ) {
    const page = await this.repository.getInventoryPage(store.id, pageNumber, limit);
    const variantIds = page.items.map((item) => item.variant.id);
    const salesRows = await this.repository.getVariantSalesRows(
      store.id,
      variantIds,
      windows.current.instantFrom,
      windows.current.instantTo,
    );
    const units = aggregateVariantUnits(salesRows);
    const trusted = store.inventoryIntelligenceMode === 'TRUSTED';

    return {
      window: windowResponse(windows),
      inventoryMode: store.inventoryIntelligenceMode,
      pagination: pagination(pageNumber, limit, page.total),
      items: page.items.map((item) => {
        const available = item.currentLevels.reduce((sum, level) => sum + level.available, 0);
        const incoming = item.currentLevels.reduce((sum, level) => sum + level.incoming, 0);
        const committed = item.currentLevels.reduce((sum, level) => sum + level.committed, 0);
        const onHand = item.currentLevels.reduce((sum, level) => sum + level.onHand, 0);
        const unitsSold = units.get(item.variant.id) ?? 0;
        // The stock forecast's pace leaves out the days without stock. A plain average only where there is no recent forecast.
        const forecast = item.variant.forecastSnapshots?.[0]?.unitsPerDay ?? null;
        const unitsPerDay = forecast === null ? unitsSold / windows.days : Number(forecast);

        return {
          inventoryItemId: item.id,
          product: item.variant.product,
          variant: {
            id: item.variant.id,
            shopifyVariantId: item.variant.shopifyVariantId,
            title: item.variant.title,
            displayName: item.variant.displayName,
            sku: item.sku,
          },
          tracked: item.tracked,
          available,
          incoming,
          committed,
          onHand,
          unitsSoldInWindow: unitsSold,
          unitsPerDay,
          daysCover:
            trusted && item.tracked && unitsPerDay > 0
              ? Math.max(0, available) / unitsPerDay
              : null,
          locations: item.currentLevels,
        };
      }),
    };
  }

  /** The canonical per-line economics for these rows (AHM-241). */
  private costsForRows(storeId: string, rows: CommerceRow[]) {
    return readLineEconomicsFacts(storeId, rows.map((row) => row.id));
  }
}
