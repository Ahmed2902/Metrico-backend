import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import type { ProductEconomics } from '../business-performance/index.js';

const num = (v: Prisma.Decimal | string | number | bigint | null | undefined) => (v === null || v === undefined ? 0 : Number(v));

export type BreakEvenEntityKind = 'CAMPAIGN' | 'GROUP' | 'AD';

/** The ad column an entity kind is grouped by. A whitelist, never user input. */
const ENTITY_COLUMN: Record<BreakEvenEntityKind, Prisma.Sql> = {
  CAMPAIGN: Prisma.raw('a."campaignId"'),
  GROUP: Prisma.raw('a."groupId"'),
  AD: Prisma.raw('a."id"'),
};

/** A mapping this confident, or one the merchant confirmed, counts. Lower-confidence guesses never feed a margin. */
export const MIN_MAPPING_CONFIDENCE = 0.8;

export interface EntityAdLinkRow {
  entityId: string;
  adId: string;
  /** Spend of the ad in the window from AD-level daily facts. */
  spend: number;
  /** False when the ad has no AD-level fact rows at all, so a zero is "not reported", not "spent nothing". */
  hasSpendRows: boolean;
  /** Null when the ad has no confident mapping. */
  productId: string | null;
}

export interface AttributedResultRow {
  provider: string | null;
  campaignExternalId: string | null;
  adGroupExternalId: string | null;
  adExternalId: string | null;
  orders: number;
  /** Sum of the orders' totals (the basis ad platforms report on). */
  orderValue: number;
  /** Sum of product net revenue over orders whose every line has it. Null when no order has it. */
  netRevenue: number | null;
  ordersWithNetRevenue: number;
}

/** Read-only queries behind break-even for the Ads screen and the ad rules (AHM-249). Genuine orders only: no test, no cancelled. */
export class BreakEvenRepository {
  /**
   * Per product over a window: the sums of the canonical per-line economics (AHM-241) for lines whose revenue and cost are both
   * known, plus the revenue of every line with a known revenue (the weight). Rows older than the store's last cost change
   * that reaches them are left out, so a stale row never stands in for a current cost.
   */
  async productEconomics(storeId: string, from: Date, to: Date): Promise<ProductEconomics[]> {
    const rows = await prisma.$queryRaw<
      Array<{ productId: string; lines: bigint; knownLines: bigint; revenue: Prisma.Decimal | null; cogs: Prisma.Decimal | null; weightRevenue: Prisma.Decimal | null }>
    >(Prisma.sql`
      SELECT f."productId",
             COUNT(*) AS "lines",
             COUNT(*) FILTER (WHERE f."revenueNet" IS NOT NULL AND f."cogsNet" IS NOT NULL) AS "knownLines",
             SUM(f."revenueNet") FILTER (WHERE f."revenueNet" IS NOT NULL AND f."cogsNet" IS NOT NULL) AS "revenue",
             SUM(f."cogsNet") FILTER (WHERE f."revenueNet" IS NOT NULL AND f."cogsNet" IS NOT NULL) AS "cogs",
             SUM(f."revenueNet") FILTER (WHERE f."revenueNet" IS NOT NULL) AS "weightRevenue"
      FROM "OrderLineEconomics" f
      JOIN "Order" o ON o."id" = f."orderId"
      LEFT JOIN "ProductEconomicsState" st ON st."storeId" = f."storeId"
      WHERE f."storeId" = ${storeId}::uuid
        AND f."productId" IS NOT NULL
        AND f."orderedAt" BETWEEN ${from} AND ${to}
        AND o."isTest" = FALSE AND o."cancelledAt" IS NULL
        AND f."computedAt" >= CASE WHEN f."orderedAt" >= COALESCE(st."costsAffectedFrom", TIMESTAMP 'infinity') THEN st."costsChangedAt" ELSE TIMESTAMP 'epoch' END
      GROUP BY f."productId"`);
    return rows.map((r) => ({ productId: r.productId, lines: num(r.lines), knownLines: num(r.knownLines), revenue: num(r.revenue), cogs: num(r.cogs), weightRevenue: num(r.weightRevenue) }));
  }

  /** Each ad under these entities with its window spend and its confident product mapping (an ad with several products gives several rows). */
  async entityAdLinks(storeId: string, kind: BreakEvenEntityKind, entityIds: string[], from: Date, to: Date): Promise<EntityAdLinkRow[]> {
    if (entityIds.length === 0) return [];
    const column = ENTITY_COLUMN[kind];
    const rows = await prisma.$queryRaw<Array<{ entityId: string; adId: string; spend: Prisma.Decimal | null; hasSpendRows: boolean; productId: string | null }>>(Prisma.sql`
      SELECT ${column} AS "entityId", a."id" AS "adId",
             (SELECT SUM(m."spend") FROM "AdvertisingDailyMetric" m WHERE m."adId" = a."id" AND m."level" = 'AD' AND m."date" BETWEEN ${from}::date AND ${to}::date) AS "spend",
             EXISTS (SELECT 1 FROM "AdvertisingDailyMetric" m WHERE m."adId" = a."id" AND m."level" = 'AD' AND m."date" BETWEEN ${from}::date AND ${to}::date) AS "hasSpendRows",
             pm."productId" AS "productId"
      FROM "AdvertisingAd" a
      JOIN "AdvertisingAccount" acc ON acc."id" = a."accountId"
      LEFT JOIN "AdvertisingProductMapping" pm
        ON pm."adId" = a."id"
       AND pm."validFrom" <= NOW() AND (pm."validUntil" IS NULL OR pm."validUntil" > NOW())
       AND (pm."isMerchantConfirmed" = TRUE OR pm."confidence" >= ${MIN_MAPPING_CONFIDENCE})
      WHERE acc."storeId" = ${storeId}::uuid AND a."deletedAt" IS NULL
        AND ${column} IN (${Prisma.join(entityIds.map((id) => Prisma.sql`${id}::uuid`))})`);
    return rows.map((r) => ({ entityId: r.entityId, adId: r.adId, spend: num(r.spend), hasSpendRows: r.hasSpendRows, productId: r.productId }));
  }

  /**
   * Orders the first-party pixel credits to a paid touch (current evidence version, paid, winning touch known), grouped by the
   * campaign, ad group and ad of the winning touch. Order value is the order total; net revenue is product net revenue from
   * the per-line economics, only for orders where every line has it.
   */
  async attributedResults(storeId: string, from: Date, to: Date, currency: string): Promise<AttributedResultRow[]> {
    const rows = await prisma.$queryRaw<
      Array<{ provider: string | null; campaignExternalId: string | null; adGroupExternalId: string | null; adExternalId: string | null; orders: bigint; orderValue: Prisma.Decimal | null; netRevenue: Prisma.Decimal | null; ordersWithNetRevenue: bigint }>
    >(Prisma.sql`
      SELECT w."provider", w."campaignExternalId", w."adGroupExternalId", w."adExternalId",
             COUNT(*) AS "orders",
             COALESCE(SUM(w."orderValue"), 0) AS "orderValue",
             SUM(w."netRevenue") AS "netRevenue",
             COUNT(w."netRevenue") AS "ordersWithNetRevenue"
      FROM (
        SELECT e."provider",
               e."touches" -> e."winningIndex" ->> 'campaignExternalId' AS "campaignExternalId",
               e."touches" -> e."winningIndex" ->> 'adGroupExternalId' AS "adGroupExternalId",
               e."touches" -> e."winningIndex" ->> 'adExternalId' AS "adExternalId",
               o."currentTotalAmount" AS "orderValue",
               (SELECT CASE WHEN COUNT(*) = 0 OR COUNT(*) FILTER (WHERE f."revenueNet" IS NULL) > 0 THEN NULL ELSE SUM(f."revenueNet") END
                  FROM "OrderLineEconomics" f WHERE f."orderId" = o."id") AS "netRevenue"
        FROM "OrderAttributionEvidence" e
        JOIN "Order" o ON o."id" = e."orderId"
        WHERE e."storeId" = ${storeId}::uuid AND e."supersededAt" IS NULL AND e."state" = 'ATTRIBUTED' AND e."paid" = TRUE
          AND e."winningIndex" IS NOT NULL
          AND o."shopifyCreatedAt" BETWEEN ${from} AND ${to} AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."currencyCode" = ${currency}
      ) w
      GROUP BY w."provider", w."campaignExternalId", w."adGroupExternalId", w."adExternalId"`);
    return rows.map((r) => ({
      provider: r.provider,
      campaignExternalId: r.campaignExternalId,
      adGroupExternalId: r.adGroupExternalId,
      adExternalId: r.adExternalId,
      orders: num(r.orders),
      orderValue: num(r.orderValue),
      netRevenue: r.netRevenue === null ? null : num(r.netRevenue),
      ordersWithNetRevenue: num(r.ordersWithNetRevenue),
    }));
  }
}

export const breakEvenRepository = new BreakEvenRepository();
