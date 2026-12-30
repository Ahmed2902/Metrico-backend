import { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import { lineRefundSql, lineValueSql, refundReadabilitySql } from '../../shopify/index.js';
import type { UnifiedAdvertisingAccountRow } from '../../advertising/index.js';
import type { RawAccountingRow, RawCandidateRow, RawResolutionRow, UnifiedMappingAccountingRow, UnifiedMappingResolutionRow, UnifiedProductAdMetricRow, UnifiedProductMappingRow} from './product-ads.queries.js';
import { decimal, integer, linesOfOrder, mappingClassificationCtes, productByKey, uuidList } from './product-ads.queries.js';
export type { UnifiedMappingAccountingRow, UnifiedMappingResolutionRow, UnifiedProductAdMetricRow, UnifiedProductMappingRow } from './product-ads.queries.js';

export interface ExactProductSpend {
  rows: Array<{ productId: string; accountId: string; currency: string | null; date: string; spend: number }>;
  /** Accounts with an ad mapped to the product: the first day with ad results, and when results were last written. */
  accounts: Array<{ productId: string; accountId: string; firstDay: string | null; lastSyncedAt: Date | null }>;
}

export class UnifiedProductAdsRepository {
  /**
   * Past ad spend per product and day, only from ads that promote exactly one of these products (shared ads are never split),
   * with what is known about each account's synced days. Every ad account of the store is read, and ads that were deleted
   * since, so a caller can tell "no spend" from "spend that is not known".
   */
  async exactDailySpend(input: { storeId: string; productIds: string[]; from: Date; to: Date }): Promise<ExactProductSpend> {
    const accounts = await prisma.advertisingAccount.findMany({ where: { storeId: input.storeId }, select: { id: true } });
    if (accounts.length === 0 || input.productIds.length === 0) return { rows: [], accounts: [] };
    const ctes = mappingClassificationCtes({ storeId: input.storeId, accountIds: accounts.map((account) => account.id), includeDeletedAds: true });
    const exact = Prisma.sql`classification.classification = 'EXACT' AND classification.exact_product_id = ANY(${input.productIds}::uuid[])`;
    const [rows, mapped] = await Promise.all([
      prisma.$queryRaw<Array<{ productId: string; accountId: string; currency: string | null; date: string; spend: Prisma.Decimal }>>(Prisma.sql`
        WITH
        ${ctes}
        SELECT classification.exact_product_id AS "productId", metric."accountId", metric."currency", to_char(metric."date", 'YYYY-MM-DD') AS date, SUM(metric."spend") AS spend
        FROM mapping_classification classification
        INNER JOIN "AdvertisingDailyMetric" metric ON metric."adId" = classification.ad_id
        WHERE ${exact}
          AND metric."level" = 'AD'::"AdvertisingMetricLevel"
          AND metric."date" BETWEEN ${input.from}::date AND ${input.to}::date
        GROUP BY 1, 2, 3, metric."date"`),
      prisma.$queryRaw<Array<{ productId: string; accountId: string; firstDay: string | null; lastSyncedAt: Date | null }>>(Prisma.sql`
        WITH
        ${ctes},
        mapped AS (
          SELECT DISTINCT classification.exact_product_id AS product_id, ad."accountId" AS account_id
          FROM mapping_classification classification
          INNER JOIN "AdvertisingAd" ad ON ad."id" = classification.ad_id
          WHERE ${exact}
        ),
        synced AS (
          SELECT ids.account_id,
            (SELECT MIN(metric."date") FROM "AdvertisingDailyMetric" metric WHERE metric."accountId" = ids.account_id AND metric."level" = 'AD'::"AdvertisingMetricLevel") AS first_day,
            (SELECT MAX(metric."syncedAt") FROM "AdvertisingDailyMetric" metric WHERE metric."accountId" = ids.account_id AND metric."level" = 'AD'::"AdvertisingMetricLevel" AND metric."date" >= ${input.from}::date) AS last_synced
          FROM (SELECT DISTINCT account_id FROM mapped) ids
        )
        SELECT mapped.product_id AS "productId", mapped.account_id AS "accountId", to_char(synced.first_day, 'YYYY-MM-DD') AS "firstDay", synced.last_synced AS "lastSyncedAt"
        FROM mapped INNER JOIN synced ON synced.account_id = mapped.account_id`),
    ]);
    return { rows: rows.map((row) => ({ ...row, spend: decimal(row.spend) ?? 0 })), accounts: mapped };
  }

  async rankedProductCandidates(input: {
    storeId: string;
    accountIds: string[];
    currency: string;
    currentFrom: Date;
    currentTo: Date;
    comparisonFrom: Date;
    comparisonTo: Date;
    metricCurrentFrom: Date;
    metricCurrentTo: Date;
    metricComparisonFrom: Date;
    metricComparisonTo: Date;
    historyComplete: boolean;
    page: number;
    limit: number;
    productId?: string;
  }): Promise<{ productIds: string[]; total: number }> {
    const offset = input.productId ? 0 : (input.page - 1) * input.limit;
    const limit = input.productId ? 1 : input.limit;
    const productFilter = input.productId
      ? Prisma.sql`AND candidate.product_id = ${input.productId}::uuid`
      : Prisma.empty;
    const explicitProductCandidate = input.productId
      ? Prisma.sql`
          UNION
          SELECT product."id" AS product_id
          FROM "Product" product
          WHERE product."id" = ${input.productId}::uuid
            AND product."storeId" = ${input.storeId}::uuid
            AND product."deletedAt" IS NULL
        `
      : Prisma.empty;
    const adMetricScope =
      input.accountIds.length > 0
        ? Prisma.sql`metric."accountId" IN (${uuidList(input.accountIds)})`
        : Prisma.sql`FALSE`;

    // Compiling the query takes seconds and running it a fraction of one, so Postgres is told not to, for this query only.
    const [, rows] = await prisma.$transaction([
      prisma.$executeRaw`SET LOCAL jit = off`,
      prisma.$queryRaw<RawCandidateRow[]>(Prisma.sql`
      WITH
      ${mappingClassificationCtes(input)},
      commerce_products AS (
        SELECT DISTINCT line_item."productId" AS product_id
        FROM "Order" orders
        CROSS JOIN ${linesOfOrder(Prisma.sql`orders."id"`)} line_item
        WHERE line_item."productId" IS NOT NULL
          AND orders."storeId" = ${input.storeId}::uuid
          AND orders."isTest" = FALSE
          AND orders."cancelledAt" IS NULL
          AND orders."currencyCode" = ${input.currency}
          AND (
            COALESCE(orders."processedAt", orders."shopifyCreatedAt") BETWEEN ${input.currentFrom} AND ${input.currentTo}
            OR COALESCE(orders."processedAt", orders."shopifyCreatedAt") BETWEEN ${input.comparisonFrom} AND ${input.comparisonTo}
          )
      ),
      current_lines AS (
        SELECT
          line_item."id",
          line_item."productId" AS product_id,
          line_item."quantity", line_item."currentQuantity",
          ${lineValueSql({ storeId: input.storeId, line: Prisma.sql`line_item`, currencyCode: Prisma.sql`orders."currencyCode"`, before: Prisma.sql`COALESCE(line_item."discountedTotal", 0)` })} AS revenue
        FROM "Order" orders
        CROSS JOIN ${linesOfOrder(Prisma.sql`orders."id"`)} line_item
        WHERE line_item."productId" IS NOT NULL
          AND orders."storeId" = ${input.storeId}::uuid
          AND orders."isTest" = FALSE
          AND orders."cancelledAt" IS NULL
          AND orders."currencyCode" = ${input.currency}
          AND COALESCE(orders."processedAt", orders."shopifyCreatedAt") BETWEEN ${input.currentFrom} AND ${input.currentTo}
      ),
      current_refunds AS (
        SELECT
          refund_line."orderLineItemId" AS line_item_id,
          COALESCE(SUM(refund_line."subtotal"), 0) AS refunds,
          COALESCE(SUM(refund_line."quantity"), 0) AS refunded_units,
          ${refundReadabilitySql(input.storeId, Prisma.sql`refund_line`)}
        FROM current_lines current_line
        CROSS JOIN LATERAL (SELECT by_line.* FROM "RefundLineItem" by_line WHERE by_line."orderLineItemId" = current_line."id" OFFSET 0) refund_line
        GROUP BY refund_line."orderLineItemId"
      ),
      -- One row per line by grouping, for the reason given at candidate_figures. The refund columns are null for a line without a refund.
      line_figures AS (
        SELECT
          MAX(product_id::text)::uuid AS product_id, MAX("quantity") AS "quantity", MAX("currentQuantity") AS "currentQuantity", MAX(revenue) AS revenue,
          MAX(refunds) AS refunds, MAX(refunded_units) AS refunded_units, MAX(refund_rows) AS refund_rows, MAX(refund_unread_rows) AS refund_unread_rows, MAX(refund_tax) AS refund_tax
        FROM (
          SELECT "id", product_id, "quantity", "currentQuantity", revenue,
            NULL::numeric AS refunds, NULL::numeric AS refunded_units, NULL::bigint AS refund_rows, NULL::bigint AS refund_unread_rows, NULL::numeric AS refund_tax
          FROM current_lines
          UNION ALL
          SELECT line_item_id, NULL::uuid, NULL::int, NULL::int, NULL::numeric, refunds, refunded_units, refund_rows, refund_unread_rows, refund_tax
          FROM current_refunds
        ) figures
        GROUP BY "id"
      ),
      current_nets AS (
        SELECT
          line.product_id,
          line.revenue - ${lineRefundSql({
            storeId: input.storeId, value: Prisma.sql`line.revenue`, quantity: Prisma.sql`line."quantity"`, currentQuantity: Prisma.sql`line."currentQuantity"`,
            refundedUnits: Prisma.sql`line.refunded_units`, refundedValue: Prisma.sql`line.refunds`, refunds: Prisma.sql`line`,
            before: Prisma.sql`LEAST(line.revenue, GREATEST(COALESCE(line.refunds, 0),
              line.revenue * GREATEST(line."quantity" - line."currentQuantity", 0) / NULLIF(line."quantity", 0), 0))`,
          })} AS net
        FROM line_figures line
      ),
      current_commerce AS (
        -- A product with a line that cannot be read has no known revenue, and ranks after every product that has one.
        SELECT product_id, CASE WHEN COUNT(*) = COUNT(net) THEN GREATEST(COALESCE(SUM(net), 0), 0) END AS net_revenue
        FROM current_nets
        GROUP BY product_id
      ),
      mapped_products AS (
        SELECT DISTINCT product_id FROM active_mapping
      ),
      candidate_ids AS (
        SELECT product_id FROM commerce_products
        UNION
        SELECT product_id FROM mapped_products
        ${explicitProductCandidate}
      ),
      current_ad_spend AS (
        SELECT metric."adId" AS ad_id, COALESCE(SUM(metric."spend"), 0) AS spend
        FROM "AdvertisingDailyMetric" metric
        WHERE ${adMetricScope}
          AND metric."level" = 'AD'::"AdvertisingMetricLevel"
          AND metric."adId" IS NOT NULL
          AND metric."currency" = ${input.currency}
          AND metric."date" BETWEEN ${input.metricCurrentFrom}::date AND ${input.metricCurrentTo}::date
        GROUP BY metric."adId"
      ),
      exact_product_spend AS (
        SELECT classification.exact_product_id AS product_id, SUM(ad_spend.spend) AS spend
        FROM mapping_classification classification
        INNER JOIN current_ad_spend ad_spend ON ad_spend.ad_id = classification.ad_id
        WHERE classification.classification = 'EXACT'
          AND classification.exact_product_id IS NOT NULL
        GROUP BY classification.exact_product_id
      ),
      -- One row per candidate by grouping, and its product by primary key. Joined freely, the planner takes these lists for a
      -- few rows and reads all candidates again for every product of the store.
      candidate_figures AS (
        SELECT product_id, MAX(spend) AS spend, MAX(net_revenue) AS net_revenue, BOOL_OR(has_sales) AS has_sales
        FROM (
          SELECT product_id, NULL::numeric AS spend, NULL::numeric AS net_revenue, FALSE AS has_sales FROM candidate_ids
          UNION ALL
          SELECT product_id, spend, NULL::numeric, FALSE FROM exact_product_spend
          UNION ALL
          SELECT product_id, NULL::numeric, net_revenue, TRUE FROM current_commerce
        ) figures
        GROUP BY product_id
      ),
      candidate AS (
        SELECT
          figures.product_id,
          figures.spend,
          CASE WHEN NOT figures.has_sales AND ${input.historyComplete} THEN 0::numeric ELSE figures.net_revenue END AS net_revenue,
          product."title"
        FROM candidate_figures figures
        CROSS JOIN ${productByKey(Prisma.sql`figures.product_id`)} product
        WHERE product."storeId" = ${input.storeId}::uuid
          AND product."deletedAt" IS NULL
      )
      SELECT candidate.product_id, COUNT(*) OVER() AS total_count
      FROM candidate
      WHERE TRUE ${productFilter}
      ORDER BY candidate.spend DESC NULLS LAST, candidate.net_revenue DESC NULLS LAST, candidate.title ASC, candidate.product_id ASC
      LIMIT ${limit} OFFSET ${offset}
    `),
    ]);

    return {
      productIds: rows.map((row) => row.product_id),
      total: rows.length > 0 ? integer(rows[0]!.total_count) : 0,
    };
  }

  async mappingAccountingRows(input: {
    storeId: string;
    accounts: UnifiedAdvertisingAccountRow[];
    currency: string;
    currentFrom: Date;
    currentTo: Date;
    comparisonFrom: Date;
    comparisonTo: Date;
  }): Promise<UnifiedMappingAccountingRow[]> {
    const accountIds = input.accounts.map((account) => account.id);
    if (accountIds.length === 0) return [];
    const rows = await prisma.$queryRaw<RawAccountingRow[]>(Prisma.sql`
      WITH
      ${mappingClassificationCtes({ storeId: input.storeId, accountIds })},
      metric_rows AS (
        SELECT
          CASE
            WHEN metric."date" BETWEEN ${input.currentFrom}::date AND ${input.currentTo}::date
              THEN 'CURRENT'
            ELSE 'COMPARISON'
          END AS period,
          metric."adId" AS ad_id,
          metric."accountId" AS account_id,
          metric."spend" AS spend
        FROM "AdvertisingDailyMetric" metric
        WHERE metric."accountId" IN (${uuidList(accountIds)})
          AND metric."level" = 'AD'::"AdvertisingMetricLevel"
          AND metric."adId" IS NOT NULL
          AND metric."currency" = ${input.currency}
          AND (
            metric."date" BETWEEN ${input.currentFrom}::date AND ${input.currentTo}::date
            OR metric."date" BETWEEN ${input.comparisonFrom}::date AND ${input.comparisonTo}::date
          )
      )
      SELECT
        metric.period,
        classification.classification,
        account."provider"::text AS provider,
        COALESCE(SUM(metric.spend), 0) AS spend
      FROM metric_rows metric
      INNER JOIN mapping_classification classification ON classification.ad_id = metric.ad_id
      INNER JOIN "AdvertisingAccount" account ON account."id" = metric.account_id
      GROUP BY metric.period, classification.classification, account."provider"
      ORDER BY metric.period, classification.classification, account."provider"
    `);
    return rows.map((row) => ({
      period: row.period,
      classification: row.classification,
      provider: row.provider,
      spend: decimal(row.spend) ?? 0,
    }));
  }

  async mappingResolutionsForProducts(
    storeId: string,
    accountIds: string[],
    productIds: string[],
  ): Promise<UnifiedMappingResolutionRow[]> {
    if (accountIds.length === 0 || productIds.length === 0) return [];
    const rows = await prisma.$queryRaw<RawResolutionRow[]>(Prisma.sql`
      WITH
      ${mappingClassificationCtes({ storeId, accountIds })},
      selected_ads AS (
        SELECT DISTINCT active.ad_id
        FROM active_mapping active
        WHERE active.product_id IN (${uuidList(productIds)})
      )
      SELECT
        classification.ad_id,
        classification.classification,
        classification.exact_product_id AS product_id,
        classification.confidence,
        classification.merchant_confirmed
      FROM mapping_classification classification
      INNER JOIN selected_ads selected ON selected.ad_id = classification.ad_id
      ORDER BY classification.ad_id
    `);
    return rows.map((row) => ({
      adId: row.ad_id,
      classification: row.classification,
      productId: row.product_id,
      confidence: decimal(row.confidence) ?? 0,
      merchantConfirmed: row.merchant_confirmed,
    }));
  }

  async activeMappings(
    storeId: string,
    accountIds: string[],
    productIds: string[],
  ): Promise<UnifiedProductMappingRow[]> {
    if (accountIds.length === 0 || productIds.length === 0) return [];
    const rows = await prisma.advertisingProductMapping.findMany({
      where: {
        validUntil: null,
        productId: { in: productIds },
        ad: {
          accountId: { in: accountIds },
          deletedAt: null,
          account: { storeId },
        },
        product: { storeId },
      },
      select: {
        id: true,
        adId: true,
        productId: true,
        variantId: true,
        granularity: true,
        source: true,
        confidence: true,
        evidenceJson: true,
        landingUrl: true,
        providerProductId: true,
        providerProductGroupId: true,
        isMerchantConfirmed: true,
        validFrom: true,
        validUntil: true,
        ad: {
          select: {
            id: true,
            providerEntityId: true,
            name: true,
            targetScope: true,
            targetScopeConfidence: true,
            targetScopeEvidence: true,
            account: {
              select: {
                id: true,
                provider: true,
                providerEntityId: true,
                name: true,
                currency: true,
              },
            },
            campaign: { select: { id: true, providerEntityId: true, name: true } },
            group: {
              select: { id: true, providerEntityId: true, kind: true, name: true },
            },
            _count: {
              select: { collectionMappings: { where: { validUntil: null } } },
            },
          },
        },
        product: {
          select: {
            id: true,
            shopifyProductId: true,
            title: true,
            status: true,
            deletedAt: true,
          },
        },
        variant: {
          select: {
            id: true,
            shopifyVariantId: true,
            title: true,
            sku: true,
          },
        },
      },
      orderBy: [{ adId: 'asc' }, { productId: 'asc' }, { variantId: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      adId: row.adId,
      productId: row.productId,
      variantId: row.variantId,
      granularity: row.granularity,
      source: row.source,
      confidence: Number(row.confidence),
      evidence: row.evidenceJson,
      landingUrl: row.landingUrl,
      providerProductId: row.providerProductId,
      providerProductGroupId: row.providerProductGroupId,
      merchantConfirmed: row.isMerchantConfirmed,
      validFrom: row.validFrom,
      validUntil: row.validUntil,
      ad: {
        id: row.ad.id,
        providerEntityId: row.ad.providerEntityId,
        name: row.ad.name,
        targetScope: row.ad.targetScope,
        targetScopeConfidence:
          row.ad.targetScopeConfidence == null ? null : Number(row.ad.targetScopeConfidence),
        targetScopeEvidence: row.ad.targetScopeEvidence,
        account: row.ad.account as UnifiedProductMappingRow['ad']['account'],
        campaign: row.ad.campaign,
        group: row.ad.group,
      },
      product: row.product,
      variant: row.variant,
      collectionMappingCount: row.ad._count.collectionMappings,
    }));
  }

  async adMetricRows(input: {
    accounts: UnifiedAdvertisingAccountRow[];
    adIds: string[];
    currentFrom: Date;
    currentTo: Date;
    comparisonFrom: Date;
    comparisonTo: Date;
  }): Promise<UnifiedProductAdMetricRow[]> {
    const accountIds = input.accounts.map((account) => account.id);
    if (accountIds.length === 0 || input.adIds.length === 0) return [];
    const periods = [
      { period: 'CURRENT' as const, from: input.currentFrom, to: input.currentTo },
      { period: 'COMPARISON' as const, from: input.comparisonFrom, to: input.comparisonTo },
    ];
    const values = await Promise.all(
      periods.map(async ({ period, from, to }) => {
        const rows = await prisma.advertisingDailyMetric.groupBy({
          by: ['adId', 'accountId', 'currency'],
          where: {
            accountId: { in: accountIds },
            level: 'AD',
            adId: { in: input.adIds },
            date: { gte: from, lte: to },
          },
          _count: { _all: true, conversions: true, conversionValue: true },
          _sum: {
            spend: true,
            impressions: true,
            clicks: true,
            conversions: true,
            conversionValue: true,
          },
        });
        return rows.flatMap((row) =>
          row.adId
            ? [{
                period,
                adId: row.adId,
                accountId: row.accountId,
                currency: row.currency,
                sourceRows: row._count._all,
                spend: decimal(row._sum.spend) ?? 0,
                impressions: integer(row._sum.impressions),
                clicks: integer(row._sum.clicks),
                conversions:
                  row._count.conversions === row._count._all
                    ? decimal(row._sum.conversions)
                    : null,
                conversionValue:
                  row._count.conversionValue === row._count._all
                    ? decimal(row._sum.conversionValue)
                    : null,
              }]
            : [],
        );
      }),
    );
    return values.flat();
  }

  async productIdentities(storeId: string, productIds: string[]) {
    const ids = [...new Set(productIds)];
    if (ids.length === 0) return [];
    return prisma.product.findMany({
      where: { storeId, id: { in: ids } },
      select: {
        id: true,
        shopifyProductId: true,
        title: true,
        status: true,
        deletedAt: true,
      },
    });
  }
}
