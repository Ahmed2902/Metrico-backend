import type { AnalyticsRepository } from '../read/meta-analytics.repository.js';
import { costCoverageIsComplete, productEconomics, unknownReasonsOf, type UnknownReasons } from './product-contribution.js';
import type { LineEconomicsFact } from '../read/line-economics.read.repository.js';
import { lineSales } from '../../shopify/index.js';

type MetaRow = Awaited<ReturnType<AnalyticsRepository['getMetaRows']>>[number];
type OrderRow = Awaited<ReturnType<AnalyticsRepository['getOrders']>>[number];
type CommerceRow = Awaited<ReturnType<AnalyticsRepository['getCommerceRows']>>[number];
type VariantSalesRow = Awaited<ReturnType<AnalyticsRepository['getVariantSalesRows']>>[number];
export type MetaMetricRow = Pick<MetaRow, 'spend' | 'impressions' | 'clicks' | 'frequency' | 'actions'> & {
  /** Undefined means legacy/native Meta evidence, where action absence is a reported zero. */
  conversionsAvailable?: boolean;
  conversionValueAvailable?: boolean;
};
type MetaAction = MetaMetricRow['actions'][number];

const PURCHASE_ACTION_PRIORITY = [
  'offsite_conversion.fb_pixel_purchase',
  'omni_purchase',
  'purchase',
];

/**
 * What "order value" and the figures made of it (average order value, MER) hold: Shopify's order total, which is what customers
 * paid. The one place that says so (docs/SALES_WITHOUT_TAX.md, "Not changed").
 */
export const ORDER_VALUE_HOLDS = 'VAT and shipping included';

export interface MetaMetrics {
  sourceRows: number;
  spend: number;
  impressions: number;
  clicks: number;
  purchases: number | null;
  purchaseValue: number | null;
  providerRoas: number | null;
  cpa: number | null;
  ctr: number | null;
  cpc: number | null;
  cpm: number | null;
  averageDailyFrequency: number | null;
}

export interface CommerceMetrics {
  orders: number;
  units: number;
  orderValue: number;
  refunds: number;
  netOrderValue: number;
  discounts: number;
  aov: number | null;
  newOrders: number;
  returningOrders: number;
  unknownCustomerOrders: number;
}

export interface ProductMetrics {
  orderCount: number;
  soldUnits: number;
  refundedUnits: number;
  netUnits: number;
  /** The three revenue amounts are null together when `unknownRevenueLines` is above 0. */
  productRevenue: number | null;
  refunds: number | null;
  netProductRevenue: number | null;
  cogs: number | null;
  costCoverage: number;
  contributionBeforeAds: number | null;
  /** Lines whose value or refund cannot be read (docs/ORDER_DISCOUNTS.md). */
  unknownRevenueLines: number;
  /** A line behind the profit has no current stored row; the profit is unknown until it is rebuilt. */
  recalculating: boolean;
  /** Why each null amount is null. Only the null ones; `{}` when there are none. */
  unknownReasons: UnknownReasons;
  /** Only with a courier. The money and `netUnits` are those of `countedUnits` (docs/COURIER_PROFIT.md). */
  delivery?: { countedUnits: number; waitingUnits: number; notDeliveredUnits: number };
}

interface MetaAccumulator {
  sourceRows: number;
  spend: number;
  impressions: number;
  clicks: number;
  purchases: number;
  purchaseValue: number;
  conversionsAvailable: boolean;
  conversionValueAvailable: boolean;
  weightedFrequency: number;
  frequencyImpressions: number;
}

interface ProductAccumulator {
  orders: Set<string>;
  soldUnits: number;
  refundedUnits: number;
  productRevenue: number;
  refunds: number;
  cogs: number;
  costCoveredUnits: number;
  costRelevantUnits: number;
  factRevenueNet: number;
  revenueUnknownLines: number;
  unknownRevenueLines: number;
  taxNotReadLines: number;
  recalculatingLines: number;
}

export function numeric(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Largest first; an unknown amount comes after every known one, never as 0. */
export function compareKnownFirst(left: number | null, right: number | null): number {
  if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
  return right - left;
}

export function percentChange(current: number | null, comparison: number | null): number | null {
  if (current === null || comparison === null) return null;
  if (comparison === 0) return current === 0 ? 0 : null;
  return (current - comparison) / Math.abs(comparison);
}

/** What says how a figure was read, not a figure: these never get a period-over-period change. */
const READ_STATE_KEYS = ['delivery', 'unknownRevenueLines', 'recalculating', 'unknownReasons'] as const;
type MetricKey<T> = Exclude<keyof T & string, (typeof READ_STATE_KEYS)[number]>;

export function metricChanges<T extends { [P in MetricKey<T>]: number | null }>(current: T, comparison: T): Record<MetricKey<T>, number | null> {
  const changes = {} as Record<MetricKey<T>, number | null>;
  for (const key of Object.keys(current) as MetricKey<T>[]) {
    if ((READ_STATE_KEYS as readonly string[]).includes(key)) continue;
    changes[key] = percentChange(current[key], comparison[key]);
  }
  return changes;
}

function purchaseRank(actionType: string): number {
  const exact = PURCHASE_ACTION_PRIORITY.indexOf(actionType);
  if (exact >= 0) return exact;
  return actionType.toLowerCase().includes('purchase') ? PURCHASE_ACTION_PRIORITY.length : 100;
}

function selectedPurchaseValue(actions: MetaAction[], kind: 'ACTION' | 'ACTION_VALUE'): number {
  const candidates = actions.filter(
    (action) => action.kind === kind && purchaseRank(action.actionType) < 100,
  );
  if (candidates.length === 0) return 0;

  const bestRank = Math.min(...candidates.map((action) => purchaseRank(action.actionType)));
  const selectedType = candidates.find((action) => purchaseRank(action.actionType) === bestRank)?.actionType;
  if (!selectedType) return 0;
  return candidates
    .filter((action) => action.actionType === selectedType)
    .reduce((sum, action) => sum + numeric(action.value), 0);
}

function selectedPurchaseRoas(actions: MetaAction[]): number | null {
  for (const kind of ['WEBSITE_PURCHASE_ROAS', 'PURCHASE_ROAS'] as const) {
    const candidates = actions.filter(
      (action) => action.kind === kind && purchaseRank(action.actionType) < 100,
    );
    if (candidates.length === 0) continue;

    const bestRank = Math.min(...candidates.map((action) => purchaseRank(action.actionType)));
    const selectedType = candidates.find((action) => purchaseRank(action.actionType) === bestRank)?.actionType;
    if (!selectedType) continue;
    const values = candidates
      .filter((action) => action.actionType === selectedType)
      .map((action) => numeric(action.value))
      .filter((value) => value > 0);
    if (values.length > 0) return Math.max(...values);
  }
  return null;
}

function emptyMeta(): MetaAccumulator {
  return {
    sourceRows: 0,
    spend: 0,
    impressions: 0,
    clicks: 0,
    purchases: 0,
    purchaseValue: 0,
    conversionsAvailable: true,
    conversionValueAvailable: true,
    weightedFrequency: 0,
    frequencyImpressions: 0,
  };
}

function addMeta(target: MetaAccumulator, row: MetaMetricRow): void {
  const spend = numeric(row.spend);
  const impressions = numeric(row.impressions);
  const frequency = row.frequency === null ? null : numeric(row.frequency);
  const conversionsAvailable = row.conversionsAvailable !== false;
  const conversionValueAvailable = row.conversionValueAvailable !== false;
  const directValue = selectedPurchaseValue(row.actions, 'ACTION_VALUE');
  const fallbackRoas = selectedPurchaseRoas(row.actions);

  target.sourceRows += 1;
  target.spend += spend;
  target.impressions += impressions;
  target.clicks += numeric(row.clicks);
  target.conversionsAvailable = target.conversionsAvailable && conversionsAvailable;
  target.conversionValueAvailable = target.conversionValueAvailable && conversionValueAvailable;
  if (conversionsAvailable) {
    target.purchases += selectedPurchaseValue(row.actions, 'ACTION');
  }
  if (conversionValueAvailable) {
    target.purchaseValue += directValue > 0 ? directValue : spend * (fallbackRoas ?? 0);
  }
  if (frequency !== null && impressions > 0) {
    target.weightedFrequency += frequency * impressions;
    // Only impressions that carry a frequency count towards the average, so a provider that does
    // not report frequency never drags the blended value towards 0.
    target.frequencyImpressions += impressions;
  }
}

function finishMeta(value: MetaAccumulator): MetaMetrics {
  const purchases =
    value.sourceRows > 0 && value.conversionsAvailable ? value.purchases : null;
  const purchaseValue =
    value.sourceRows > 0 && value.conversionValueAvailable ? value.purchaseValue : null;
  return {
    sourceRows: value.sourceRows,
    spend: value.spend,
    impressions: value.impressions,
    clicks: value.clicks,
    purchases,
    purchaseValue,
    providerRoas: purchaseValue !== null && value.spend > 0 ? purchaseValue / value.spend : null,
    cpa: purchases !== null && purchases > 0 ? value.spend / purchases : null,
    ctr: value.impressions > 0 ? value.clicks / value.impressions : null,
    cpc: value.clicks > 0 ? value.spend / value.clicks : null,
    cpm: value.impressions > 0 ? (value.spend / value.impressions) * 1_000 : null,
    averageDailyFrequency:
      value.frequencyImpressions > 0 ? value.weightedFrequency / value.frequencyImpressions : null,
  };
}

export function emptyMetaMetrics(): MetaMetrics {
  return finishMeta(emptyMeta());
}

export function aggregateMeta(rows: MetaMetricRow[]): MetaMetrics {
  const total = emptyMeta();
  for (const row of rows) addMeta(total, row);
  return finishMeta(total);
}

export function aggregateMetaBy<T extends MetaMetricRow>(
  rows: T[],
  entityId: (row: T) => string | null,
): Map<string, MetaMetrics> {
  const groups = new Map<string, MetaAccumulator>();
  for (const row of rows) {
    const id = entityId(row);
    if (!id) continue;
    const value = groups.get(id) ?? emptyMeta();
    addMeta(value, row);
    groups.set(id, value);
  }
  return new Map([...groups.entries()].map(([id, value]) => [id, finishMeta(value)]));
}

export function orderDate(row: Pick<OrderRow, 'processedAt' | 'shopifyCreatedAt'>): Date {
  return row.processedAt ?? row.shopifyCreatedAt;
}

export function commerceRowDate(row: CommerceRow): Date {
  return row.order.processedAt ?? row.order.shopifyCreatedAt;
}

export function aggregateOrders(rows: OrderRow[], currency: string): CommerceMetrics {
  let units = 0;
  let orderValue = 0;
  let refunds = 0;
  let discounts = 0;
  let newOrders = 0;
  let returningOrders = 0;
  let unknownCustomerOrders = 0;
  let orders = 0;

  for (const row of rows) {
    if (row.currencyCode !== currency) continue;
    orders += 1;
    units += row.currentSubtotalLineItemsQuantity ?? 0;
    orderValue += numeric(row.currentTotalAmount);
    discounts += numeric(row.currentTotalDiscountsAmount);
    refunds += row.refunds
      .filter((refund) => !refund.currencyCode || refund.currencyCode === currency)
      .reduce((sum, refund) => sum + numeric(refund.totalRefunded), 0);

    if (!row.customerJourneyReady || row.customerOrderIndex === null) {
      unknownCustomerOrders += 1;
    } else if (row.customerOrderIndex === 1) {
      newOrders += 1;
    } else if (row.customerOrderIndex > 1) {
      returningOrders += 1;
    } else {
      unknownCustomerOrders += 1;
    }
  }

  return {
    orders,
    units,
    orderValue,
    refunds,
    netOrderValue: orderValue,
    discounts,
    aov: orders > 0 ? orderValue / orders : null,
    newOrders,
    returningOrders,
    unknownCustomerOrders,
  };
}

export function aggregateProducts(
  rows: CommerceRow[],
  facts: Map<string, LineEconomicsFact>,
  currency: string,
): Map<string, ProductMetrics> {
  const groups = new Map<string, ProductAccumulator>();

  for (const row of rows) {
    if (!row.productId || row.order.currencyCode !== currency) continue;
    const value = groups.get(row.productId) ?? {
      orders: new Set<string>(),
      soldUnits: 0,
      refundedUnits: 0,
      productRevenue: 0,
      refunds: 0,
      cogs: 0,
      costCoveredUnits: 0,
      costRelevantUnits: 0,
      factRevenueNet: 0,
      revenueUnknownLines: 0,
      unknownRevenueLines: 0,
      taxNotReadLines: 0,
      recalculatingLines: 0,
    };
    const sales = lineSales(row);

    value.orders.add(row.order.id);
    value.soldUnits += row.quantity;
    value.refundedUnits += sales.units;
    if (sales.productRevenue === null || sales.refunds === null) value.unknownRevenueLines += 1;
    else {
      value.productRevenue += sales.productRevenue;
      value.refunds += sales.refunds;
    }
    // Cost and net revenue come from the line's canonical row (the Money statement's numbers). A line without a current
    // row counts as not covered and as unknown revenue, so a missing row can never make a product look profitable.
    const fact = facts.get(row.id);
    value.costRelevantUnits += row.quantity;
    if (sales.reason === 'TAX_NOT_READ' || fact?.taxNotRead) value.taxNotReadLines += 1;
    if (!fact) value.recalculatingLines += 1;
    if (fact && fact.cogsNet !== null) {
      value.cogs += fact.cogsNet;
      value.costCoveredUnits += row.quantity;
    }
    if (fact && fact.revenueNet !== null) value.factRevenueNet += fact.revenueNet;
    else value.revenueUnknownLines += 1;
    groups.set(row.productId, value);
  }

  return new Map(
    [...groups.entries()].map(([productId, value]) => {
      const productRevenue = value.unknownRevenueLines > 0 ? null : value.productRevenue;
      const refunds = value.unknownRevenueLines > 0 ? null : value.refunds;
      const economics = productEconomics({
        productRevenue,
        refunds,
        rawCogs: value.cogs,
        costCoveredUnits: value.costCoveredUnits,
        costRelevantUnits: value.costRelevantUnits,
        factRevenueNet: value.factRevenueNet,
        revenueUnknownLines: value.revenueUnknownLines,
        unknownRevenueLines: value.unknownRevenueLines,
        taxNotReadLines: value.taxNotReadLines,
        recalculatingLines: value.recalculatingLines,
      });
      return [
        productId,
        {
          orderCount: value.orders.size,
          soldUnits: value.soldUnits,
          refundedUnits: value.refundedUnits,
          netUnits: Math.max(0, value.soldUnits - value.refundedUnits),
          productRevenue,
          refunds,
          ...economics,
        },
      ];
    }),
  );
}

export function emptyProductMetrics(): ProductMetrics {
  return {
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
  };
}

export function aggregateVariantUnits(rows: VariantSalesRow[]): Map<string, number> {
  const units = new Map<string, number>();
  for (const row of rows) {
    if (!row.variantId) continue;
    const restocked = row.refundLines
      .filter((refund) => refund.restocked)
      .reduce((sum, refund) => sum + refund.quantity, 0);
    const inventoryConsumed = Math.max(0, row.quantity - restocked);
    units.set(row.variantId, (units.get(row.variantId) ?? 0) + inventoryConsumed);
  }
  return units;
}

/**
 * All the products together. With the store's `order-discount-net` switch on (`discountNet`), the total is the sum of the
 * products' own net revenue, one unknown product makes it unknown, and so does one unknown profit for the profit. With it
 * off the earlier sums are kept as they were.
 */
export function totalProductMetrics(products: Iterable<ProductMetrics>, options: { discountNet?: boolean } = {}): ProductMetrics {
  let orderCount = 0;
  let soldUnits = 0;
  let refundedUnits = 0;
  let productRevenue = 0;
  let refunds = 0;
  let net = 0;
  let cogs = 0;
  let coveredWeight = 0;
  let weight = 0;
  let coveredUnits = 0;
  let hasCogs = true;
  let unknownRevenueLines = 0;
  let unreadable = false;
  let taxNotRead = false;
  let profitUnknown = false;
  let recalculating = false;
  let netUnits = 0;
  let delivery: ProductMetrics['delivery'];

  for (const product of products) {
    netUnits += product.netUnits;
    if (product.delivery) {
      delivery ??= { countedUnits: 0, waitingUnits: 0, notDeliveredUnits: 0 };
      delivery.countedUnits += product.delivery.countedUnits;
      delivery.waitingUnits += product.delivery.waitingUnits;
      delivery.notDeliveredUnits += product.delivery.notDeliveredUnits;
    }
    orderCount += product.orderCount;
    soldUnits += product.soldUnits;
    refundedUnits += product.refundedUnits;
    unknownRevenueLines += product.unknownRevenueLines;
    recalculating ||= product.recalculating;
    taxNotRead ||= Object.values(product.unknownReasons).includes('TAX_NOT_READ');
    if (product.contributionBeforeAds === null) profitUnknown = true;
    coveredUnits += product.soldUnits * product.costCoverage;
    if (product.productRevenue === null || product.refunds === null || product.netProductRevenue === null) unreadable = true;
    else {
      productRevenue += product.productRevenue;
      refunds += product.refunds;
      net += product.netProductRevenue;
      weight += product.netProductRevenue;
      coveredWeight += product.netProductRevenue * product.costCoverage;
    }
    if (product.cogs === null) hasCogs = false;
    else cogs += product.cogs;
  }

  const netProductRevenue = unreadable ? null : options.discountNet ? net : Math.max(0, productRevenue - refunds);
  // Coverage is weighted by revenue. Without a known revenue there is nothing to weight by, so units carry it.
  // With a courier and nothing delivered yet the store earned 0, which is known and not a missing cost.
  const costCoverage = unreadable ? (soldUnits > 0 ? coveredUnits / soldUnits : 0) : weight > 0 ? coveredWeight / weight : delivery?.countedUnits === 0 ? 1 : 0;
  const usableCogs = hasCogs && costCoverageIsComplete(costCoverage) ? cogs : null;
  const contributionBeforeAds =
    usableCogs === null || netProductRevenue === null || (options.discountNet && profitUnknown) ? null : netProductRevenue - usableCogs;
  const amounts = { productRevenue: unreadable ? null : productRevenue, refunds: unreadable ? null : refunds, netProductRevenue };
  return {
    orderCount,
    soldUnits,
    refundedUnits,
    netUnits: delivery ? netUnits : Math.max(0, soldUnits - refundedUnits),
    ...(delivery ? { delivery } : {}),
    ...amounts,
    cogs: usableCogs,
    costCoverage,
    contributionBeforeAds,
    unknownRevenueLines,
    recalculating,
    unknownReasons: unknownReasonsOf({ ...amounts, cogs: usableCogs, contributionBeforeAds, sold: soldUnits > 0, recalculating, unreadable, taxNotRead }),
  };
}
