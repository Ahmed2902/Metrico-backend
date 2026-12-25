import { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import { lineRefundSql, lineValueSql, refundReadabilitySql } from '../../shopify/index.js';

export type LegacyProductAdsPeriod = 'CURRENT' | 'COMPARISON';

type RawTotalRow = {
  period: LegacyProductAdsPeriod;
  net_product_revenue: Prisma.Decimal | string | number | null;
  unknown_revenue_lines: bigint | number | null;
};

/** Null when a line of any product cannot be read (docs/ORDER_DISCOUNTS.md). */
export type LegacyProductAdsRevenueTotal = { netProductRevenue: number | null; unknownRevenueLines: number };

function decimal(value: Prisma.Decimal | string | number | null): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * @deprecated Remove with AHM-240 once the legacy Product Ads endpoints are retired.
 *
 * Compatibility-only full-scope commerce total. This returns at most two aggregate rows and never
 * loads the detailed product universe. Product selection, mapping, paid-media accounting and page
 * enrichment remain owned by UnifiedProductAdsService.
 */
export class LegacyProductAdsCompatibilityRepository {
  async netProductRevenueTotals(input: {
    storeId: string;
    currency: string;
    currentFrom: Date;
    currentTo: Date;
    comparisonFrom: Date;
    comparisonTo: Date;
  }): Promise<Record<LegacyProductAdsPeriod, LegacyProductAdsRevenueTotal>> {
    const rows = await prisma.$queryRaw<RawTotalRow[]>(Prisma.sql`
      WITH scoped_lines AS (
        SELECT
          CASE
            WHEN COALESCE(orders."processedAt", orders."shopifyCreatedAt")
              BETWEEN ${input.currentFrom} AND ${input.currentTo}
              THEN 'CURRENT'
            ELSE 'COMPARISON'
          END AS period,
          line_item."id" AS line_item_id,
          line_item."productId" AS product_id,
          line_item."quantity", line_item."currentQuantity",
          ${lineValueSql({ storeId: input.storeId, line: Prisma.sql`line_item`, currencyCode: Prisma.sql`orders."currencyCode"`, before: Prisma.sql`COALESCE(line_item."discountedTotal", 0)` })} AS revenue
        FROM "OrderLineItem" line_item
        INNER JOIN "Order" orders ON orders."id" = line_item."orderId"
        WHERE line_item."productId" IS NOT NULL
          AND orders."storeId" = ${input.storeId}::uuid
          AND orders."isTest" = FALSE
          AND orders."cancelledAt" IS NULL
          AND orders."currencyCode" = ${input.currency}
          AND (
            COALESCE(orders."processedAt", orders."shopifyCreatedAt")
              BETWEEN ${input.currentFrom} AND ${input.currentTo}
            OR COALESCE(orders."processedAt", orders."shopifyCreatedAt")
              BETWEEN ${input.comparisonFrom} AND ${input.comparisonTo}
          )
      ),
      refund_by_line AS (
        SELECT
          scoped.period,
          scoped.line_item_id,
          COALESCE(SUM(refund_line."subtotal"), 0) AS refunds,
          COALESCE(SUM(refund_line."quantity"), 0) AS refunded_units,
          ${refundReadabilitySql(input.storeId, Prisma.sql`refund_line`)}
        FROM scoped_lines scoped
        INNER JOIN "RefundLineItem" refund_line
          ON refund_line."orderLineItemId" = scoped.line_item_id
        GROUP BY scoped.period, scoped.line_item_id
      ),
      line_nets AS (
        SELECT
          scoped.period,
          scoped.product_id,
          scoped.revenue - ${lineRefundSql({
            storeId: input.storeId, value: Prisma.sql`scoped.revenue`, quantity: Prisma.sql`scoped."quantity"`, currentQuantity: Prisma.sql`scoped."currentQuantity"`,
            refundedUnits: Prisma.sql`refunds.refunded_units`, refundedValue: Prisma.sql`refunds.refunds`, refunds: Prisma.sql`refunds`,
            before: Prisma.sql`LEAST(scoped.revenue, GREATEST(COALESCE(refunds.refunds, 0),
              scoped.revenue * GREATEST(scoped."quantity" - scoped."currentQuantity", 0) / NULLIF(scoped."quantity", 0), 0))`,
          })} AS net
        FROM scoped_lines scoped
        LEFT JOIN refund_by_line refunds
          ON refunds.period = scoped.period
          AND refunds.line_item_id = scoped.line_item_id
      ),
      product_totals AS (
        SELECT period, product_id, GREATEST(COALESCE(SUM(net), 0), 0) AS net_product_revenue, COUNT(*) - COUNT(net) AS unknown_lines
        FROM line_nets
        GROUP BY period, product_id
      )
      SELECT period, COALESCE(SUM(net_product_revenue), 0) AS net_product_revenue, SUM(unknown_lines) AS unknown_revenue_lines
      FROM product_totals
      GROUP BY period
    `);

    const result: Record<LegacyProductAdsPeriod, LegacyProductAdsRevenueTotal> = {
      CURRENT: { netProductRevenue: 0, unknownRevenueLines: 0 },
      COMPARISON: { netProductRevenue: 0, unknownRevenueLines: 0 },
    };
    for (const row of rows) {
      const unknownRevenueLines = Number(row.unknown_revenue_lines ?? 0);
      result[row.period] = { netProductRevenue: unknownRevenueLines > 0 ? null : decimal(row.net_product_revenue), unknownRevenueLines };
    }
    return result;
  }
}
