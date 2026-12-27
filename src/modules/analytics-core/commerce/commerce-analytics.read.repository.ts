import { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import type { CourierSales } from '../../../lib/closed-parcels.js';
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

/** Units by what the courier made of their orders: counted and not delivered on the day it did, waiting on the day the order was placed. */
export interface ProductDelivery {
  countedUnits: number;
  countedRefundedUnits: number;
  waitingUnits: number;
  notDeliveredUnits: number;
}

export interface CommerceProductEconomicsAggregateRow {
  period: CommerceOrderPeriod;
  productId: string;
  orderCount: number;
  soldUnits: number;
  refundedUnits: number;
  /** Only with `courierSales`. The money of this row is that of `countedUnits`. */
  delivery?: ProductDelivery;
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
  counted_refunded_units: bigint | number | null;
  waiting_units: bigint | number | null;
  not_delivered_units: bigint | number | null;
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
  /** Given: the money is that of the orders that count as sales. `orderCount`, `soldUnits` and `refundedUnits` stay what was ordered. */
  courierSales?: { current: CourierSales; comparison: CourierSales } | null;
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
    // With a courier the units ordered are those of the orders placed in a period, and the money is that of the orders Money counts in it.
    const courier = input.courierSales;
    const ids = (list: string[], period: CommerceOrderPeriod, sale: string) => Prisma.sql`SELECT unnest(${list}::uuid[]) AS id, ${period}::text AS period, ${sale}::text AS sale`;
    const sales = courier
      ? Prisma.sql`sales AS (${Prisma.join(
          (['CURRENT', 'COMPARISON'] as const).flatMap((period) => {
            const read = period === 'CURRENT' ? courier.current : courier.comparison;
            return [ids(read.counted, period, 'COUNTED'), ids(read.notDelivered, period, 'NOT_DELIVERED'), ids(read.waiting, period, 'WAITING')];
          }),
          ' UNION ALL ',
        )}),`
      : Prisma.empty;
    const orSold = courier ? Prisma.sql`OR o."id" IN (SELECT id FROM sales)` : Prisma.empty;
    const summedLines = courier
      ? Prisma.sql`SELECT e.*, e.placed_period AS period, TRUE AS placed, NULL::text AS sale FROM enriched_lines e WHERE e.placed_period IS NOT NULL
          UNION ALL
          SELECT e.*, sales.period, FALSE, sales.sale FROM enriched_lines e INNER JOIN sales ON sales.id = e."orderId"`
      : Prisma.sql`SELECT e.*, e.placed_period AS period, TRUE AS placed, 'COUNTED' AS sale FROM enriched_lines e`;

    const rows = await prisma.$queryRaw<RawCommerceProductEconomicsAggregateRow[]>(Prisma.sql`
      WITH ${sales}
      scoped_lines AS (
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
            WHEN (
              o."processedAt" BETWEEN ${input.comparisonFrom} AND ${input.comparisonTo}
              OR (
                o."processedAt" IS NULL
                AND o."shopifyCreatedAt" BETWEEN ${input.comparisonFrom} AND ${input.comparisonTo}
              )
            ) THEN 'COMPARISON'
          END AS placed_period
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
            ${orSold}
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
      ),
      summed_lines AS (${summedLines})
      SELECT
        period,
        "productId" AS product_id,
        COUNT(DISTINCT "orderId") FILTER (WHERE placed) AS order_count,
        COALESCE(SUM("quantity") FILTER (WHERE placed), 0) AS sold_units,
        COALESCE(SUM(refunded_units) FILTER (WHERE placed), 0) AS refunded_units,
        COALESCE(SUM(product_revenue) FILTER (WHERE sale = 'COUNTED'), 0) AS product_revenue,
        COALESCE(SUM(refunds) FILTER (WHERE sale = 'COUNTED'), 0) AS refunds,
        COALESCE(SUM(fact_cogs_net) FILTER (WHERE sale = 'COUNTED' AND has_fact AND fact_cogs_net IS NOT NULL), 0) AS raw_cogs,
        COALESCE(SUM("quantity") FILTER (WHERE sale = 'COUNTED' AND has_fact AND fact_cogs_net IS NOT NULL), 0) AS cost_covered_units,
        COALESCE(SUM("quantity") FILTER (WHERE sale = 'COUNTED'), 0) AS cost_relevant_units,
        COALESCE(SUM(fact_revenue_net) FILTER (WHERE sale = 'COUNTED' AND has_fact AND fact_revenue_net IS NOT NULL), 0) AS fact_revenue_net,
        COUNT(*) FILTER (WHERE sale = 'COUNTED' AND (NOT has_fact OR fact_revenue_net IS NULL)) AS revenue_unknown_lines,
        COUNT(*) FILTER (WHERE sale = 'COUNTED' AND (product_revenue IS NULL OR refunds IS NULL)) AS unknown_revenue_lines,
        COUNT(*) FILTER (WHERE sale = 'COUNTED' AND (fact_tax_not_read OR (readable_with_tax AND product_revenue IS NULL))) AS tax_not_read_lines,
        COUNT(*) FILTER (WHERE sale = 'COUNTED' AND (NOT has_fact)) AS recalculating_lines,
        COALESCE(SUM(refunded_units) FILTER (WHERE sale = 'COUNTED'), 0) AS counted_refunded_units,
        COALESCE(SUM("quantity") FILTER (WHERE sale = 'WAITING'), 0) AS waiting_units,
        COALESCE(SUM("quantity") FILTER (WHERE sale = 'NOT_DELIVERED'), 0) AS not_delivered_units,
        ${orderDiscountNetSql(Prisma.sql`${input.storeId}::uuid`)} AS discount_net
      FROM summed_lines
      GROUP BY period, "productId"
      ORDER BY period, "productId"
    `);

    return rows.map((row) => ({
      period: row.period,
      productId: row.product_id,
      orderCount: numeric(row.order_count),
      soldUnits: numeric(row.sold_units),
      refundedUnits: numeric(row.refunded_units),
      ...(courier
        ? {
            delivery: {
              countedUnits: numeric(row.cost_relevant_units),
              countedRefundedUnits: numeric(row.counted_refunded_units),
              waitingUnits: numeric(row.waiting_units),
              notDeliveredUnits: numeric(row.not_delivered_units),
            },
          }
        : {}),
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
