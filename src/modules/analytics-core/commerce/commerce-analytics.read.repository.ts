import { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import { currentLineRuleSql, orderDiscountNetSql, salesWithoutTaxSql } from '../../feature-flags/index.js';
import { lineNetTotalSql, lineRefundSql, lineValueSql, refundReadabilitySql } from '../../shopify/index.js';

export type CommerceOrderPeriod = 'CURRENT' | 'COMPARISON';
export type CommerceCustomerSegment = 'NEW' | 'RETURNING' | 'UNKNOWN';

export interface CommerceOrderAggregateRow {
  period: CommerceOrderPeriod;
  segment: CommerceCustomerSegment;
  orders: number;
  units: number;
  orderValue: number;
  refunds: number;
  discounts: number;
}

export interface CommerceProductEconomicsAggregateRow {
  period: CommerceOrderPeriod;
  productId: string;
  orderCount: number;
  soldUnits: number;
  refundedUnits: number;
  /** Null, with `refunds`, when a line cannot be read (docs/ORDER_DISCOUNTS.md). */
  productRevenue: number | null;
  refunds: number | null;
  rawCogs: number;
  costCoveredUnits: number;
  costRelevantUnits: number;
  /** Net revenue summed from the canonical line rows (AHM-241); only meaningful when `revenueUnknownLines` is 0. */
  factRevenueNet: number;
  /** Lines with no current canonical row, or whose revenue is Unknown. */
  revenueUnknownLines: number;
  /** Lines whose value or refund cannot be read. Always 0 with the store's switch off. */
  unknownRevenueLines: number;
  /** Lines unknown only because their tax is not read (docs/SALES_WITHOUT_TAX.md). Absent means none. */
  taxNotReadLines?: number;
  /** Lines with no current canonical row. */
  recalculatingLines: number;
  /** The store's `order-discount-net` switch, as this query read it. */
  discountNet: boolean;
}

type RawCommerceOrderAggregateRow = {
  period: CommerceOrderPeriod;
  segment: CommerceCustomerSegment;
  orders: bigint;
  units: bigint | number | null;
  order_value: Prisma.Decimal | string | number | null;
  refunds: Prisma.Decimal | string | number | null;
  discounts: Prisma.Decimal | string | number | null;
};

type RawCommerceProductEconomicsAggregateRow = {
  period: CommerceOrderPeriod;
  product_id: string;
  order_count: bigint;
  sold_units: bigint | number | null;
  refunded_units: bigint | number | null;
  product_revenue: Prisma.Decimal | string | number | null;
  refunds: Prisma.Decimal | string | number | null;
  raw_cogs: Prisma.Decimal | string | number | null;
  cost_covered_units: bigint | number | null;
  cost_relevant_units: bigint | number | null;
  fact_revenue_net: Prisma.Decimal | string | number | null;
  revenue_unknown_lines: bigint | number | null;
  unknown_revenue_lines: bigint | number | null;
  recalculating_lines: bigint | number | null;
  tax_not_read_lines: bigint | number | null;
  discount_net: boolean;
};

function numeric(value: Prisma.Decimal | string | number | bigint | null): number {
  if (value === null) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export type CommerceAggregateInput = {
  storeId: string;
  currency: string;
  currentFrom: Date;
  currentTo: Date;
  comparisonFrom: Date;
  comparisonTo: Date;
};

export type CommerceProductAggregateInput = CommerceAggregateInput & {
  /** Restrict list-page economics to already-paged product identities. Omit for store-wide totals. */
  productIds?: string[];
};

/**
 * High-volume Shopify commerce analytics reads.
 *
 * PostgreSQL performs the broad scan/joins and returns compact aggregate rows instead of
 * materializing complete Order / OrderLineItem / Refund / VariantCost histories in Node.
 */
export class CommerceAnalyticsReadRepository {
  async getOrderAggregates(input: CommerceAggregateInput): Promise<CommerceOrderAggregateRow[]> {
    const rows = await prisma.$queryRaw<RawCommerceOrderAggregateRow[]>(Prisma.sql`
      WITH scoped_orders AS (
        SELECT
          o."id",
          CASE
            WHEN (
              o."processedAt" BETWEEN ${input.currentFrom} AND ${input.currentTo}
              OR (
                o."processedAt" IS NULL
                AND o."shopifyCreatedAt" BETWEEN ${input.currentFrom} AND ${input.currentTo}
              )
            ) THEN 'CURRENT'
            ELSE 'COMPARISON'
          END AS period,
          CASE
            WHEN o."customerJourneyReady" IS NOT TRUE OR o."customerOrderIndex" IS NULL
              THEN 'UNKNOWN'
            WHEN o."customerOrderIndex" = 1
              THEN 'NEW'
            WHEN o."customerOrderIndex" > 1
              THEN 'RETURNING'
            ELSE 'UNKNOWN'
          END AS segment,
          COALESCE(o."currentSubtotalLineItemsQuantity", 0) AS units,
          COALESCE(o."currentTotalAmount", 0) AS order_value,
          COALESCE(o."currentTotalDiscountsAmount", 0) AS discounts
        FROM "Order" o
        WHERE o."storeId" = ${input.storeId}::uuid
          AND o."isTest" = FALSE
          AND o."cancelledAt" IS NULL
          AND o."currencyCode" = ${input.currency}
          AND (
            o."processedAt" BETWEEN ${input.currentFrom} AND ${input.currentTo}
            OR (
              o."processedAt" IS NULL
              AND o."shopifyCreatedAt" BETWEEN ${input.currentFrom} AND ${input.currentTo}
            )
            OR o."processedAt" BETWEEN ${input.comparisonFrom} AND ${input.comparisonTo}
            OR (
              o."processedAt" IS NULL
              AND o."shopifyCreatedAt" BETWEEN ${input.comparisonFrom} AND ${input.comparisonTo}
            )
          )
      ),
      refund_totals AS (
        SELECT
          r."orderId",
          COALESCE(
            SUM(r."totalRefunded") FILTER (
              WHERE r."currencyCode" IS NULL OR r."currencyCode" = ${input.currency}
            ),
            0
          ) AS refunds
        FROM "Refund" r
        INNER JOIN scoped_orders scoped ON scoped."id" = r."orderId"
        GROUP BY r."orderId"
      )
      SELECT
        scoped.period,
        scoped.segment,
        COUNT(*) AS orders,
        COALESCE(SUM(scoped.units), 0) AS units,
        COALESCE(SUM(scoped.order_value), 0) AS order_value,
        COALESCE(SUM(refunds.refunds), 0) AS refunds,
        COALESCE(SUM(scoped.discounts), 0) AS discounts
      FROM scoped_orders scoped
      LEFT JOIN refund_totals refunds ON refunds."orderId" = scoped."id"
      GROUP BY scoped.period, scoped.segment
      ORDER BY scoped.period, scoped.segment
    `);

    return rows.map((row) => ({
      period: row.period,
      segment: row.segment,
      orders: numeric(row.orders),
      units: numeric(row.units),
      orderValue: numeric(row.order_value),
      refunds: numeric(row.refunds),
      discounts: numeric(row.discounts),
    }));
  }

  async getProductEconomicsAggregates(
    input: CommerceProductAggregateInput,
  ): Promise<CommerceProductEconomicsAggregateRow[]> {
    if (input.productIds?.length === 0) return [];
    const productFilter = input.productIds
      ? Prisma.sql`AND li."productId" IN (${Prisma.join(
          input.productIds.map((productId) => Prisma.sql`${productId}::uuid`),
        )})`
      : Prisma.empty;

    const rows = await prisma.$queryRaw<RawCommerceProductEconomicsAggregateRow[]>(Prisma.sql`
      WITH scoped_lines AS (
        SELECT
          li."id",
          li."orderId",
          li."productId",
          li."variantId",
          li."quantity",
          li."currentQuantity",
          ${lineValueSql({ storeId: input.storeId, line: Prisma.sql`li`, currencyCode: Prisma.sql`o."currencyCode"`, before: Prisma.sql`COALESCE(li."discountedTotal", 0)` })} AS product_revenue,
          -- Readable with its tax: when the line is still unknown, the tax is why. For the reason only.
          CASE WHEN ${salesWithoutTaxSql(Prisma.sql`${input.storeId}::uuid`)} THEN ${lineNetTotalSql(Prisma.sql`li`, Prisma.sql`o."currencyCode"`)} IS NOT NULL ELSE FALSE END AS readable_with_tax,
          o."shopifyCreatedAt" AS created_at,
          COALESCE(o."processedAt", o."shopifyCreatedAt") AS order_at,
          CASE
            WHEN (
              o."processedAt" BETWEEN ${input.currentFrom} AND ${input.currentTo}
              OR (
                o."processedAt" IS NULL
                AND o."shopifyCreatedAt" BETWEEN ${input.currentFrom} AND ${input.currentTo}
              )
            ) THEN 'CURRENT'
            ELSE 'COMPARISON'
          END AS period
        FROM "OrderLineItem" li
        INNER JOIN "Order" o ON o."id" = li."orderId"
        WHERE li."productId" IS NOT NULL
          ${productFilter}
          AND o."storeId" = ${input.storeId}::uuid
          AND o."isTest" = FALSE
          AND o."cancelledAt" IS NULL
          AND o."currencyCode" = ${input.currency}
          AND (
            o."processedAt" BETWEEN ${input.currentFrom} AND ${input.currentTo}
            OR (
              o."processedAt" IS NULL
              AND o."shopifyCreatedAt" BETWEEN ${input.currentFrom} AND ${input.currentTo}
            )
            OR o."processedAt" BETWEEN ${input.comparisonFrom} AND ${input.comparisonTo}
            OR (
              o."processedAt" IS NULL
              AND o."shopifyCreatedAt" BETWEEN ${input.comparisonFrom} AND ${input.comparisonTo}
            )
          )
      ),
      refund_line_totals AS (
        SELECT
          rli."orderLineItemId",
          COALESCE(SUM(rli."quantity"), 0) AS refunded_units,
          COALESCE(SUM(rli."subtotal"), 0) AS refunds,
          COALESCE(SUM(rli."quantity") FILTER (WHERE rli."restocked" = TRUE), 0) AS restocked_units,
          ${refundReadabilitySql(input.storeId, Prisma.sql`rli`)}
        FROM "RefundLineItem" rli
        INNER JOIN scoped_lines scoped ON scoped."id" = rli."orderLineItemId"
        GROUP BY rli."orderLineItemId"
      ),
      enriched_lines AS (
        SELECT
          scoped.*,
          LEAST(scoped."quantity", GREATEST(COALESCE(refunds.refunded_units, 0), scoped."quantity" - scoped."currentQuantity", 0)) AS refunded_units,
          ${lineRefundSql({
            storeId: input.storeId, value: Prisma.sql`scoped.product_revenue`, quantity: Prisma.sql`scoped."quantity"`, currentQuantity: Prisma.sql`scoped."currentQuantity"`,
            refundedUnits: Prisma.sql`refunds.refunded_units`, refundedValue: Prisma.sql`refunds.refunds`, refunds: Prisma.sql`refunds`,
            before: Prisma.sql`LEAST(scoped.product_revenue, GREATEST(COALESCE(refunds.refunds, 0),
            scoped.product_revenue * GREATEST(scoped."quantity" - scoped."currentQuantity", 0) / NULLIF(scoped."quantity", 0), 0))`,
          })} AS refunds,
          -- The line's canonical economics (AHM-241): the row exists and is not older than the last cost change
          -- that reaches it, and was worked out with the line rule the store's switch asks for.
          fact.id IS NOT NULL AS has_fact,
          fact."revenueNet" AS fact_revenue_net,
          fact."cogsNet" AS fact_cogs_net,
          fact."taxNotRead" AS fact_tax_not_read
        FROM scoped_lines scoped
        LEFT JOIN refund_line_totals refunds ON refunds."orderLineItemId" = scoped."id"
        LEFT JOIN "ProductEconomicsState" state ON state."storeId" = ${input.storeId}::uuid
        LEFT JOIN "OrderLineEconomics" fact
          ON fact."orderLineItemId" = scoped."id"
          AND ${currentLineRuleSql(Prisma.sql`fact`, Prisma.sql`${input.storeId}::uuid`)}
          AND fact."computedAt" >= CASE
            WHEN scoped.created_at >= COALESCE(state."costsAffectedFrom", TIMESTAMP 'infinity') THEN state."costsChangedAt"
            ELSE TIMESTAMP 'epoch'
          END
      )
      SELECT
        period,
        "productId" AS product_id,
        COUNT(DISTINCT "orderId") AS order_count,
        COALESCE(SUM("quantity"), 0) AS sold_units,
        COALESCE(SUM(refunded_units), 0) AS refunded_units,
        COALESCE(SUM(product_revenue), 0) AS product_revenue,
        COALESCE(SUM(refunds), 0) AS refunds,
        COALESCE(SUM(fact_cogs_net) FILTER (WHERE has_fact AND fact_cogs_net IS NOT NULL), 0) AS raw_cogs,
        COALESCE(SUM("quantity") FILTER (WHERE has_fact AND fact_cogs_net IS NOT NULL), 0) AS cost_covered_units,
        COALESCE(SUM("quantity"), 0) AS cost_relevant_units,
        COALESCE(SUM(fact_revenue_net) FILTER (WHERE has_fact AND fact_revenue_net IS NOT NULL), 0) AS fact_revenue_net,
        COUNT(*) FILTER (WHERE NOT has_fact OR fact_revenue_net IS NULL) AS revenue_unknown_lines,
        COUNT(*) FILTER (WHERE product_revenue IS NULL OR refunds IS NULL) AS unknown_revenue_lines,
        COUNT(*) FILTER (WHERE fact_tax_not_read OR (readable_with_tax AND product_revenue IS NULL)) AS tax_not_read_lines,
        COUNT(*) FILTER (WHERE NOT has_fact) AS recalculating_lines,
        ${orderDiscountNetSql(Prisma.sql`${input.storeId}::uuid`)} AS discount_net
      FROM enriched_lines
      GROUP BY period, "productId"
      ORDER BY period, "productId"
    `);

    return rows.map((row) => ({
      period: row.period,
      productId: row.product_id,
      orderCount: numeric(row.order_count),
      soldUnits: numeric(row.sold_units),
      refundedUnits: numeric(row.refunded_units),
      // A sum skips the lines it cannot read, so it is a total only when there are none.
      productRevenue: numeric(row.unknown_revenue_lines) > 0 ? null : numeric(row.product_revenue),
      refunds: numeric(row.unknown_revenue_lines) > 0 ? null : numeric(row.refunds),
      rawCogs: numeric(row.raw_cogs),
      costCoveredUnits: numeric(row.cost_covered_units),
      costRelevantUnits: numeric(row.cost_relevant_units),
      factRevenueNet: numeric(row.fact_revenue_net),
      revenueUnknownLines: numeric(row.revenue_unknown_lines),
      unknownRevenueLines: numeric(row.unknown_revenue_lines),
      taxNotReadLines: numeric(row.tax_not_read_lines),
      recalculatingLines: numeric(row.recalculating_lines),
      discountNet: row.discount_net,
    }));
  }
}
