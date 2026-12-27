import { type UnifiedAdvertisingAccountRow, type UnifiedAdvertisingProvider } from '../../advertising/index.js';
import type { IntelligenceStorefrontReadRepository } from '../read/intelligence-storefront.read.repository.js';
import { REQUIRED_COST_COVERAGE, soldEconomics, type UnknownReason, type UnknownReasons, type CommerceAnalyticsReadRepository } from '../../analytics-core/index.js';
import { type UnifiedMappingResolutionRow, type UnifiedProductAdMetricRow } from './product-ads.repository.js';


export const MIN_AUTOMATIC_MAPPING_CONFIDENCE = 0.7;
export const MIN_COST_COVERAGE = REQUIRED_COST_COVERAGE;

export type Confidence = 'LOW' | 'MEDIUM' | 'HIGH';
export type MappingResolution = UnifiedMappingResolutionRow;

export type ProductCommerce = {
  evidenceAvailable: boolean;
  orderCount: number | null;
  soldUnits: number | null;
  refundedUnits: number | null;
  netUnits: number | null;
  productRevenue: number | null;
  refunds: number | null;
  netProductRevenue: number | null;
  cogs: number | null;
  costCoverage: number | null;
  contributionBeforeAds: number | null;
  /** Only with a courier, as on the Products list. */
  delivery?: { countedUnits: number; waitingUnits: number; notDeliveredUnits: number };
  /** Lines whose value or refund cannot be read (docs/ORDER_DISCOUNTS.md). */
  unknownRevenueLines: number;
  /** The profit waits for its stored rows. */
  recalculating: boolean;
  /** Why a null amount is null. Without commerce evidence `evidenceAvailable` says it, and this is empty. */
  unknownReasons: UnknownReasons;
};

export type ProductAdvertising = {
  evidenceAvailable: boolean;
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  providerConversions: number | null;
  providerConversionValue: number | null;
  byProvider: Array<{
    provider: UnifiedAdvertisingProvider;
    spend: number;
    impressions: number;
    clicks: number;
    providerConversions: number | null;
    providerConversionValue: number | null;
  }>;
};

export function emptyCommerce(available: boolean): ProductCommerce {
  return available
    ? {
        evidenceAvailable: true,
        orderCount: 0,
        soldUnits: 0,
        refundedUnits: 0,
        netUnits: 0,
        productRevenue: 0,
        refunds: 0,
        netProductRevenue: 0,
        cogs: null,
        costCoverage: 0,
        contributionBeforeAds: null,
        unknownRevenueLines: 0,
        recalculating: false,
        unknownReasons: {},
      }
    : {
        evidenceAvailable: false,
        orderCount: null,
        soldUnits: null,
        refundedUnits: null,
        netUnits: null,
        productRevenue: null,
        refunds: null,
        netProductRevenue: null,
        cogs: null,
        costCoverage: null,
        contributionBeforeAds: null,
        unknownRevenueLines: 0,
        recalculating: false,
        unknownReasons: {},
      };
}

export function commerceFromAggregate(
  row:
    | Awaited<
        ReturnType<CommerceAnalyticsReadRepository['getProductEconomicsAggregates']>
      >[number]
    | undefined,
  historyComplete: boolean,
): ProductCommerce {
  if (!historyComplete) return emptyCommerce(false);
  if (!row) return emptyCommerce(true);
  return {
    evidenceAvailable: true,
    orderCount: row.orderCount,
    soldUnits: row.soldUnits,
    refundedUnits: row.refundedUnits,
    productRevenue: row.productRevenue,
    refunds: row.refunds,
    ...soldEconomics(row),
  };
}

/** The profit after ads is unknown for the reason the profit before ads is. When only the ad evidence is missing, the limitations say so. */
export const afterAdsReasons = (commerce: ProductCommerce): { contributionAfterAds?: UnknownReason } =>
  commerce.unknownReasons.contributionBeforeAds ? { contributionAfterAds: commerce.unknownReasons.contributionBeforeAds } : {};

export function aggregateAdRows(
  rows: UnifiedProductAdMetricRow[],
  accountsById: Map<string, UnifiedAdvertisingAccountRow>,
): ProductAdvertising {
  if (rows.length === 0) {
    return {
      evidenceAvailable: false,
      spend: null,
      impressions: null,
      clicks: null,
      providerConversions: null,
      providerConversionValue: null,
      byProvider: [],
    };
  }
  const providers = new Map<UnifiedAdvertisingProvider, UnifiedProductAdMetricRow[]>();
  for (const row of rows) {
    const provider = accountsById.get(row.accountId)?.provider;
    if (!provider) continue;
    const values = providers.get(provider) ?? [];
    values.push(row);
    providers.set(provider, values);
  }
  const sum = (
    values: UnifiedProductAdMetricRow[],
    field: 'spend' | 'impressions' | 'clicks',
  ) => values.reduce((total, row) => total + row[field], 0);
  const completeNullableSum = (
    values: UnifiedProductAdMetricRow[],
    field: 'conversions' | 'conversionValue',
  ) => {
    // Provider attribution totals are authoritative only when every contributing row reports the
    // metric. A genuine zero remains a known zero; any null makes the aggregate unavailable.
    if (values.length === 0 || values.some((row) => row[field] === null)) return null;
    return values.reduce((total, row) => total + (row[field] ?? 0), 0);
  };
  const byProvider = [...providers.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([provider, values]) => ({
      provider,
      spend: sum(values, 'spend'),
      impressions: sum(values, 'impressions'),
      clicks: sum(values, 'clicks'),
      providerConversions: completeNullableSum(values, 'conversions'),
      providerConversionValue: completeNullableSum(values, 'conversionValue'),
    }));
  return {
    evidenceAvailable: true,
    spend: sum(rows, 'spend'),
    impressions: sum(rows, 'impressions'),
    clicks: sum(rows, 'clicks'),
    providerConversions: completeNullableSum(rows, 'conversions'),
    providerConversionValue: completeNullableSum(rows, 'conversionValue'),
    byProvider,
  };
}

export function pixelMetrics(
  row:
    | Awaited<ReturnType<IntelligenceStorefrontReadRepository['getEvidence']>>[number]
    | undefined,
) {
  if (!row) return { available: false as const, metrics: null };
  const divide = (num: number, den: number) => (den > 0 ? num / den : null);
  return {
    available: true as const,
    metrics: {
      sessions: row.sessionCount,
      productViewSessions: row.productViewSessionCount,
      addToCartSessions: row.addToCartSessionCount,
      checkoutStartSessions: row.checkoutStartSessionCount,
      linkedPurchaseSessions: row.linkedPurchaseSessionCount,
      productViewRate: divide(row.productViewSessionCount, row.sessionCount),
      viewToCartRate: divide(row.addToCartSessionCount, row.productViewSessionCount),
      checkoutStartRate: divide(row.checkoutStartSessionCount, row.addToCartSessionCount),
      linkedPurchaseRate: divide(row.linkedPurchaseSessionCount, row.sessionCount),
      cartAbandonmentRate:
        row.cartViewSessionCount > 0
          ? 1 - row.cartViewPurchaseSessionCount / row.cartViewSessionCount
          : null,
      // Product-level checkout-start → purchase overlap is not currently materialized. The
      // repository intentionally computes that overlap only for STORE evidence, so treating the
      // product placeholder zero as observed completion would fabricate 100% abandonment.
      checkoutAbandonmentRate: null,
    },
  };
}

export function inventoryStatus(input: {
  trusted: boolean;
  available: number | null;
  unitsPerDay: number | null;
  restockLeadTimeDays: number;
  lowStockThreshold: number;
}) {
  if (!input.trusted || input.available === null) {
    return { state: 'UNAVAILABLE' as const, daysCover: null };
  }
  const daysCover =
    input.unitsPerDay !== null && input.unitsPerDay > 0
      ? Math.max(0, input.available) / input.unitsPerDay
      : null;
  if (input.available <= 0) return { state: 'SOLD_OUT' as const, daysCover };
  if (daysCover !== null && daysCover <= input.restockLeadTimeDays) {
    return { state: 'STOCKOUT_RISK' as const, daysCover };
  }
  if (input.available <= input.lowStockThreshold) {
    return { state: 'LOW_STOCK' as const, daysCover };
  }
  if (input.unitsPerDay === 0 && input.available > input.lowStockThreshold * 3) {
    return { state: 'OVERSTOCK_WEAK_DEMAND' as const, daysCover };
  }
  return { state: 'HEALTHY' as const, daysCover };
}

export function rankCompare(
  left: {
    current: { advertising: ProductAdvertising; commerce: ProductCommerce };
    product: { title: string };
  },
  right: {
    current: { advertising: ProductAdvertising; commerce: ProductCommerce };
    product: { title: string };
  },
) {
  const spend =
    (right.current.advertising.spend ?? -1) - (left.current.advertising.spend ?? -1);
  if (spend !== 0) return spend;
  const revenue =
    (right.current.commerce.netProductRevenue ?? -1) -
    (left.current.commerce.netProductRevenue ?? -1);
  if (revenue !== 0) return revenue;
  return left.product.title.localeCompare(right.product.title);
}

export function insertRanked<T>(
  items: T[],
  item: T,
  maxItems: number,
  compare: (a: T, b: T) => number,
) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (compare(item, items[middle]!) < 0) high = middle;
    else low = middle + 1;
  }
  items.splice(low, 0, item);
  if (items.length > maxItems) items.pop();
}
