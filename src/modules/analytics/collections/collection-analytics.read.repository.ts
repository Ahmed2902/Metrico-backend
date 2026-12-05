import { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import type { AnalyticsWindows } from '../../analytics-core/index.js';

export type CollectionPeriod = 'CURRENT' | 'COMPARISON';

export type RawCollectionMetricRow = {
  total_count: bigint;
  collection_id: string | null;
  shopify_collection_id: string | null;
  title: string | null;
  handle: string | null;
  image_url: string | null;
  product_count: bigint | number | null;
  period: CollectionPeriod | null;
  order_count: bigint | number | null;
  sold_units: bigint | number | null;
  refunded_units: bigint | number | null;
  product_revenue: Prisma.Decimal | string | number | null;
  refunds: Prisma.Decimal | string | number | null;
};

export class CollectionAnalyticsReadRepository {
  listMetricRows(input: {
    storeId: string;
    currency: string;
    windows: AnalyticsWindows;
    offset: number;
    limit: number;
  }) {
    return prisma.$queryRaw<RawCollectionMetricRow[]>(Prisma.sql`
      WITH all_collections AS (
        SELECT
          c."id",
          c."shopifyCollectionId",
          c."title",
          c."handle",
          c."imageUrl",
          COUNT(membership."productId") AS product_count
        FROM "Collection" c
        LEFT JOIN "ProductCollection" membership ON membership."collectionId" = c."id"
        WHERE c."storeId" = ${input.storeId}::uuid
          AND c."deletedAt" IS NULL
        GROUP BY c."id"
      ),
      page_collections AS MATERIALIZED (
        SELECT *
        FROM all_collections
        ORDER BY "title" ASC, "id" ASC
        OFFSET ${input.offset}
        LIMIT ${input.limit}
      ),
      scoped_lines AS (
        SELECT
          page."id" AS collection_id,
          line."id" AS line_id,
          line."orderId" AS order_id,
          line."quantity", line."currentQuantity",
          COALESCE(line."discountedTotal", 0) AS product_revenue,
          CASE
            WHEN (
              orders."processedAt" BETWEEN ${input.windows.current.instantFrom} AND ${input.windows.current.instantTo}
              OR (
                orders."processedAt" IS NULL
                AND orders."shopifyCreatedAt" BETWEEN ${input.windows.current.instantFrom} AND ${input.windows.current.instantTo}
              )
            ) THEN 'CURRENT'
            ELSE 'COMPARISON'
          END AS period
        FROM page_collections page
        INNER JOIN "ProductCollection" membership ON membership."collectionId" = page."id"
        INNER JOIN "OrderLineItem" line ON line."productId" = membership."productId"
        INNER JOIN "Order" orders ON orders."id" = line."orderId"
        WHERE orders."storeId" = ${input.storeId}::uuid
          AND orders."isTest" = FALSE
          AND orders."cancelledAt" IS NULL
          AND orders."currencyCode" = ${input.currency}
          AND (
            orders."processedAt" BETWEEN ${input.windows.current.instantFrom} AND ${input.windows.current.instantTo}
            OR (
              orders."processedAt" IS NULL
              AND orders."shopifyCreatedAt" BETWEEN ${input.windows.current.instantFrom} AND ${input.windows.current.instantTo}
            )
            OR orders."processedAt" BETWEEN ${input.windows.comparison.instantFrom} AND ${input.windows.comparison.instantTo}
            OR (
              orders."processedAt" IS NULL
              AND orders."shopifyCreatedAt" BETWEEN ${input.windows.comparison.instantFrom} AND ${input.windows.comparison.instantTo}
            )
          )
      ),
      refund_totals AS (
        SELECT
          refund_line."orderLineItemId" AS line_id,
          COALESCE(SUM(refund_line."quantity"), 0) AS refunded_units,
          COALESCE(SUM(refund_line."subtotal"), 0) AS refunds
        FROM "RefundLineItem" refund_line
        INNER JOIN (SELECT DISTINCT line_id FROM scoped_lines) scoped ON scoped.line_id = refund_line."orderLineItemId"
        GROUP BY refund_line."orderLineItemId"
      ),
      aggregates AS (
        SELECT
          scoped.collection_id,
          scoped.period,
          COUNT(DISTINCT scoped.order_id) AS order_count,
          COALESCE(SUM(scoped."quantity"), 0) AS sold_units,
          COALESCE(SUM(LEAST(scoped."quantity", GREATEST(COALESCE(refunds.refunded_units, 0), scoped."quantity" - scoped."currentQuantity", 0))), 0) AS refunded_units,
          COALESCE(SUM(scoped.product_revenue), 0) AS product_revenue,
          COALESCE(SUM(LEAST(scoped.product_revenue, GREATEST(COALESCE(refunds.refunds, 0), scoped.product_revenue * GREATEST(scoped."quantity" - scoped."currentQuantity", 0) / NULLIF(scoped."quantity", 0), 0))), 0) AS refunds
        FROM scoped_lines scoped
        LEFT JOIN refund_totals refunds ON refunds.line_id = scoped.line_id
        GROUP BY scoped.collection_id, scoped.period
      ),
      periods(period) AS (VALUES ('CURRENT'::text), ('COMPARISON'::text)),
      page_metrics AS (
        SELECT
          page."id" AS collection_id,
          page."shopifyCollectionId" AS shopify_collection_id,
          page."title",
          page."handle",
          page."imageUrl" AS image_url,
          page.product_count,
          periods.period,
          COALESCE(aggregate.order_count, 0) AS order_count,
          COALESCE(aggregate.sold_units, 0) AS sold_units,
          COALESCE(aggregate.refunded_units, 0) AS refunded_units,
          COALESCE(aggregate.product_revenue, 0) AS product_revenue,
          COALESCE(aggregate.refunds, 0) AS refunds
        FROM page_collections page
        CROSS JOIN periods
        LEFT JOIN aggregates aggregate
          ON aggregate.collection_id = page."id"
          AND aggregate.period = periods.period
      )
      SELECT
        (SELECT COUNT(*) FROM all_collections) AS total_count,
        metrics.collection_id,
        metrics.shopify_collection_id,
        metrics.title,
        metrics.handle,
        metrics.image_url,
        metrics.product_count,
        metrics.period,
        metrics.order_count,
        metrics.sold_units,
        metrics.refunded_units,
        metrics.product_revenue,
        metrics.refunds
      FROM (SELECT 1) anchor
      LEFT JOIN page_metrics metrics ON TRUE
      ORDER BY metrics.title ASC NULLS LAST, metrics.collection_id ASC NULLS LAST, metrics.period ASC NULLS LAST
    `);
  }
}

export const collectionAnalyticsReadRepository = new CollectionAnalyticsReadRepository();
