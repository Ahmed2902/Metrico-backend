import { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import { currentLineRuleSql } from '../../feature-flags/index.js';
import { lineRefundSql, lineValueSql, refundReadabilitySql } from '../../shopify/index.js';

export interface IntelligenceCommerceEvidenceRow {
  productId: string;
  shopifyProductId: string;
  title: string;
  sourceOrderLineCount: number;
  soldUnits: number;
  refundedUnits: number;
  restockedUnits: number;
  netUnits: number;
  cogsUnits: number;
  revenue: number;
  refunds: number;
  /** Net COGS summed from the canonical line rows (AHM-241); only the lines that have a known cost. */
  cogs: number;
  costCoveredUnits: number;
  costRelevantUnits: number;
  factRevenueNet: number;
  revenueUnknownLines: number;
  /** Lines whose value or refund cannot be read; `revenue` and `refunds` are not totals when it is above 0. Always 0 with the store's switch off. */
  unknownRevenueLines: number;
}

export interface IntelligenceInventoryEvidenceRow {
  productId: string;
  sourceInventoryLevelCount: number;
  available: number;
  /** The pace of the stored stock forecast, days without stock left out. Null: no recent forecast for every variant it covers. */
  forecastUnitsPerDay?: number | null;
}

type RawIntelligenceCommerceEvidenceRow = {
  product_id: string;
  shopify_product_id: string;
  title: string;
  source_order_line_count: bigint;
  sold_units: bigint | number | null;
  refunded_units: bigint | number | null;
  restocked_units: bigint | number | null;
  net_units: bigint | number | null;
  cogs_units: bigint | number | null;
  revenue: Prisma.Decimal | string | number | null;
  refunds: Prisma.Decimal | string | number | null;
  cogs: Prisma.Decimal | string | number | null;
  cost_covered_units: bigint | number | null;
  cost_relevant_units: bigint | number | null;
  fact_revenue_net: Prisma.Decimal | string | number | null;
  revenue_unknown_lines: bigint | number | null;
  unknown_revenue_lines: bigint | number | null;
};

type RawIntelligenceInventoryEvidenceRow = {
  product_id: string;
  source_inventory_level_count: bigint;
  available: bigint | number | null;
  forecast_units_per_day: Prisma.Decimal | number | null;
};

function numeric(value: Prisma.Decimal | string | number | bigint | null): number {
  if (value === null) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * High-volume Shopify evidence reads for the deterministic intelligence engine.
 *
 * The rule layer needs product-level economics/depletion plus current available stock. PostgreSQL
 * resolves refunds, historical unit costs, and multi-location inventory before returning compact
 * product rows instead of complete line/refund/cost/inventory histories.
 */
export class IntelligenceCommerceReadRepository {
  async getProductEvidenceAggregates(input: {
    storeId: string;
    currency: string;
    from: Date;
    to: Date;
  }): Promise<IntelligenceCommerceEvidenceRow[]> {
    const rows = await prisma.$queryRaw<RawIntelligenceCommerceEvidenceRow[]>(Prisma.sql`
      WITH scoped_orders AS (
        SELECT
          o."id",
          o."currencyCode",
          COALESCE(o."processedAt", o."shopifyCreatedAt") AS order_at,
          o."shopifyCreatedAt" AS created_at
        FROM "Order" o
        WHERE o."storeId" = ${input.storeId}::uuid
          AND o."isTest" = FALSE
          AND o."cancelledAt" IS NULL
          AND o."currencyCode" = ${input.currency}
          AND (
            o."processedAt" BETWEEN ${input.from} AND ${input.to}
            OR (
              o."processedAt" IS NULL
              AND o."shopifyCreatedAt" BETWEEN ${input.from} AND ${input.to}
            )
          )
      ),
      scoped_lines AS (
        SELECT
          li."id",
          li."orderId",
          li."productId",
          li."variantId",
          li."quantity",
          li."currentQuantity",
          ${lineValueSql({ storeId: input.storeId, line: Prisma.sql`li`, currencyCode: Prisma.sql`scoped."currencyCode"`, before: Prisma.sql`COALESCE(li."discountedTotal", 0)` })} AS revenue,
          scoped.order_at,
          scoped.created_at,
          product."shopifyProductId" AS shopify_product_id,
          product."title"
        FROM "OrderLineItem" li
        INNER JOIN scoped_orders scoped ON scoped."id" = li."orderId"
        INNER JOIN "Product" product ON product."id" = li."productId"
        WHERE li."productId" IS NOT NULL
      ),
      refund_line_totals AS (
        SELECT
          refund_line."orderLineItemId" AS order_line_item_id,
          COALESCE(SUM(refund_line."quantity"), 0) AS refunded_units,
          COALESCE(SUM(refund_line."quantity") FILTER (WHERE refund_line."restocked" = TRUE), 0) AS restocked_units,
          COALESCE(SUM(refund_line."subtotal"), 0) AS refunds,
          ${refundReadabilitySql(input.storeId, Prisma.sql`refund_line`)}
        FROM "RefundLineItem" refund_line
        INNER JOIN scoped_lines scoped ON scoped."id" = refund_line."orderLineItemId"
        GROUP BY refund_line."orderLineItemId"
      ),
      enriched_lines AS (
        SELECT
          scoped.*,
          COALESCE(refunds.refunded_units, 0) AS refunded_units,
          COALESCE(refunds.restocked_units, 0) AS restocked_units,
          ${lineRefundSql({
            storeId: input.storeId, value: Prisma.sql`scoped.revenue`, quantity: Prisma.sql`scoped."quantity"`, currentQuantity: Prisma.sql`scoped."currentQuantity"`,
            refundedUnits: Prisma.sql`refunds.refunded_units`, refundedValue: Prisma.sql`refunds.refunds`, refunds: Prisma.sql`refunds`,
            before: Prisma.sql`COALESCE(refunds.refunds, 0)`,
          })} AS refunds,
          GREATEST(scoped."quantity" - COALESCE(refunds.refunded_units, 0), 0) AS net_units,
          GREATEST(scoped."quantity" - COALESCE(refunds.restocked_units, 0), 0) AS cogs_units,
          fact.id IS NOT NULL AS has_fact,
          fact."revenueNet" AS fact_revenue_net,
          fact."cogsNet" AS fact_cogs_net
        FROM scoped_lines scoped
        LEFT JOIN refund_line_totals refunds ON refunds.order_line_item_id = scoped."id"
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
        enriched."productId" AS product_id,
        enriched.shopify_product_id,
        enriched."title",
        COUNT(*) AS source_order_line_count,
        COALESCE(SUM(enriched."quantity"), 0) AS sold_units,
        COALESCE(SUM(enriched.refunded_units), 0) AS refunded_units,
        COALESCE(SUM(enriched.restocked_units), 0) AS restocked_units,
        COALESCE(SUM(enriched.net_units), 0) AS net_units,
        COALESCE(SUM(enriched.cogs_units), 0) AS cogs_units,
        COALESCE(SUM(enriched.revenue), 0) AS revenue,
        COALESCE(SUM(enriched.refunds), 0) AS refunds,
        COALESCE(SUM(enriched.fact_cogs_net) FILTER (WHERE enriched.has_fact AND enriched.fact_cogs_net IS NOT NULL), 0) AS cogs,
        COALESCE(SUM(enriched."quantity") FILTER (WHERE enriched.has_fact AND enriched.fact_cogs_net IS NOT NULL), 0) AS cost_covered_units,
        COALESCE(SUM(enriched."quantity"), 0) AS cost_relevant_units,
        COALESCE(SUM(enriched.fact_revenue_net) FILTER (WHERE enriched.has_fact AND enriched.fact_revenue_net IS NOT NULL), 0) AS fact_revenue_net,
        COUNT(*) FILTER (WHERE NOT enriched.has_fact OR enriched.fact_revenue_net IS NULL) AS revenue_unknown_lines,
        COUNT(*) FILTER (WHERE enriched.revenue IS NULL OR enriched.refunds IS NULL) AS unknown_revenue_lines
      FROM enriched_lines enriched
      GROUP BY enriched."productId", enriched.shopify_product_id, enriched."title"
      ORDER BY enriched."productId"
    `);

    return rows.map((row) => ({
      productId: row.product_id,
      shopifyProductId: row.shopify_product_id,
      title: row.title,
      sourceOrderLineCount: numeric(row.source_order_line_count),
      soldUnits: numeric(row.sold_units),
      refundedUnits: numeric(row.refunded_units),
      restockedUnits: numeric(row.restocked_units),
      netUnits: numeric(row.net_units),
      cogsUnits: numeric(row.cogs_units),
      revenue: numeric(row.revenue),
      refunds: numeric(row.refunds),
      cogs: numeric(row.cogs),
      costCoveredUnits: numeric(row.cost_covered_units),
      costRelevantUnits: numeric(row.cost_relevant_units),
      factRevenueNet: numeric(row.fact_revenue_net),
      revenueUnknownLines: numeric(row.revenue_unknown_lines),
      unknownRevenueLines: numeric(row.unknown_revenue_lines),
    }));
  }

  async getInventoryEvidenceAggregates(
    storeId: string,
    productIds?: string[],
  ): Promise<IntelligenceInventoryEvidenceRow[]> {
    if (productIds?.length === 0) return [];
    const productFilter = productIds
      ? Prisma.sql`AND variant."productId" IN (${Prisma.join(
          productIds.map((productId) => Prisma.sql`${productId}::uuid`),
        )})`
      : Prisma.empty;
    const rows = await prisma.$queryRaw<RawIntelligenceInventoryEvidenceRow[]>(Prisma.sql`
      SELECT
        variant."productId" AS product_id,
        COUNT(*) AS source_inventory_level_count,
        COALESCE(SUM(level."available"), 0) AS available,
        MAX(pace.units_per_day) AS forecast_units_per_day
      FROM "InventoryLevelCurrent" level
      INNER JOIN "InventoryItem" item ON item."id" = level."inventoryItemId"
      INNER JOIN "ProductVariant" variant ON variant."id" = item."variantId"
      INNER JOIN "Product" product ON product."id" = variant."productId"
      INNER JOIN "Location" location ON location."id" = level."locationId"
      LEFT JOIN (
        SELECT sold."productId", CASE WHEN COUNT(*) = COUNT(forecast."unitsPerDay") THEN SUM(forecast."unitsPerDay") END AS units_per_day
        FROM "InventoryForecastSnapshot" forecast INNER JOIN "ProductVariant" sold ON sold."id" = forecast."variantId"
        WHERE forecast."storeId" = ${storeId}::uuid AND sold."deletedAt" IS NULL
          AND forecast."date" = (SELECT MAX(latest."date") FROM "InventoryForecastSnapshot" latest WHERE latest."storeId" = ${storeId}::uuid AND latest."capturedAt" > NOW() - INTERVAL '3 days')
        GROUP BY sold."productId"
      ) pace ON pace."productId" = variant."productId"
      WHERE item."storeId" = ${storeId}::uuid
        AND item."deletedAt" IS NULL
        AND variant."deletedAt" IS NULL
        AND product."deletedAt" IS NULL
        AND location."deletedAt" IS NULL
        AND location."isActive" = TRUE
        ${productFilter}
      GROUP BY variant."productId"
      ORDER BY variant."productId"
    `);

    return rows.map((row) => ({
      productId: row.product_id,
      sourceInventoryLevelCount: numeric(row.source_inventory_level_count),
      available: numeric(row.available),
      forecastUnitsPerDay: row.forecast_units_per_day == null ? null : numeric(row.forecast_units_per_day),
    }));
  }
}
