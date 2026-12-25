import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { currentLineRuleSql, orderDiscountNetSql } from '../feature-flags/index.js';
import { lineNetTotalSql } from '../shopify/index.js';
import { PARCEL_CAME_BACK } from '../inventory/index.js';
import type { OrderOutcomeDay, OrderPriceDay, PriceChange, VariantDay } from './price-changes.js';

/** Variants whose past order prices are read for older changes, the most ordered first. */
export const ORDER_PRICE_VARIANT_LIMIT = 500;
/** Recorded changes of the page's products that are read to cut windows and to name siblings. */
const NEIGHBOUR_LIMIT = 20_000;

const num = (value: Prisma.Decimal | string | number | bigint | null | undefined) => (value === null || value === undefined ? 0 : Number(value));

/** The store-local day of a timestamp column that holds UTC without a zone. */
const localDay = (column: Prisma.Sql, timezone: string) => Prisma.sql`(${column} AT TIME ZONE 'UTC' AT TIME ZONE ${timezone})::date`;

interface ChangeRow {
  id: string;
  variantId: string;
  productId: string;
  day: string;
  oldPrice: Prisma.Decimal;
  newPrice: Prisma.Decimal;
}

const toChange = (r: ChangeRow): PriceChange => ({ id: r.id, variantId: r.variantId, productId: r.productId, changedOn: r.day, oldPrice: num(r.oldPrice), newPrice: num(r.newPrice), source: 'SHOPIFY' });

/** Read-only: price changes and what the changed variants sold around them. Everything is filtered by the trusted store id. */
export class PriceChangesRepository {
  async recordingSince(storeId: string): Promise<Date | null> {
    return (await prisma.variantPriceRecording.findUnique({ where: { storeId }, select: { startedAt: true } }))?.startedAt ?? null;
  }

  /** The store's oldest synced order: days before it have no sales data, which is not the same as no sales. */
  async firstOrderAt(storeId: string): Promise<Date | null> {
    return (await prisma.order.findFirst({ where: { storeId }, orderBy: { shopifyCreatedAt: 'asc' }, select: { shopifyCreatedAt: true } }))?.shopifyCreatedAt ?? null;
  }

  /**
   * Recorded changes, one per variant and store-local day: the day's first old price to its last new one. A day that ends at
   * the price it started with is no change. A change from a price of zero is left out, because a percentage of zero does not exist.
   */
  private recorded(input: { storeId: string; timezone: string; currency: string; from: Date; filter: Prisma.Sql }) {
    return Prisma.sql`
      SELECT (ARRAY_AGG(c."id" ORDER BY c."changedAt" DESC, c."recordedAt" DESC, c."id" DESC))[1] AS "id",
             c."variantId", v."productId", ${localDay(Prisma.sql`c."changedAt"`, input.timezone)} AS day,
             (ARRAY_AGG(c."oldPrice" ORDER BY c."changedAt" ASC, c."recordedAt" ASC, c."id" ASC))[1] AS "oldPrice",
             (ARRAY_AGG(c."newPrice" ORDER BY c."changedAt" DESC, c."recordedAt" DESC, c."id" DESC))[1] AS "newPrice"
      FROM "VariantPriceChange" c
      JOIN "ProductVariant" v ON v."id" = c."variantId" AND v."storeId" = c."storeId"
      WHERE c."storeId" = ${input.storeId}::uuid AND c."currency" = ${input.currency} AND c."changedAt" >= ${input.from} ${input.filter}
      GROUP BY 2, 3, 4`;
  }

  async recordedPage(input: { storeId: string; timezone: string; currency: string; from: Date; productId?: string | undefined; offset: number; limit: number }): Promise<{ total: number; items: PriceChange[] }> {
    const filter = input.productId ? Prisma.sql`AND v."productId" = ${input.productId}::uuid` : Prisma.empty;
    const base = Prisma.sql`SELECT * FROM (${this.recorded({ ...input, filter })}) d WHERE d."oldPrice" <> d."newPrice" AND d."oldPrice" > 0`;
    const [total, rows] = await Promise.all([
      prisma.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`SELECT COUNT(*) AS total FROM (${base}) t`),
      prisma.$queryRaw<ChangeRow[]>(Prisma.sql`
        SELECT t."id", t."variantId", t."productId", to_char(t.day, 'YYYY-MM-DD') AS day, t."oldPrice", t."newPrice"
        FROM (${base}) t ORDER BY t.day DESC, t."id" ASC LIMIT ${input.limit} OFFSET ${input.offset}`),
    ]);
    return { total: num(total[0]?.total), items: rows.map(toChange) };
  }

  /** Every recorded change of these products from a day on, including changes outside the requested period. */
  async recordedForProducts(input: { storeId: string; timezone: string; currency: string; from: Date; productIds: string[] }): Promise<PriceChange[]> {
    if (input.productIds.length === 0) return [];
    const rows = await prisma.$queryRaw<ChangeRow[]>(Prisma.sql`
      SELECT t."id", t."variantId", t."productId", to_char(t.day, 'YYYY-MM-DD') AS day, t."oldPrice", t."newPrice"
      FROM (${this.recorded({ ...input, filter: Prisma.sql`AND v."productId" = ANY(${input.productIds}::uuid[])` })}) t
      WHERE t."oldPrice" <> t."newPrice" ORDER BY t.day DESC LIMIT ${NEIGHBOUR_LIMIT}`);
    return rows.map(toChange);
  }

  /**
   * What online store orders were charged per unit before any discount, by variant, store-local day and price. Only variants
   * that were sold at more than one price. Draft, POS, test, cancelled, B2B and other-currency orders are not a listed price.
   */
  async orderPrices(input: { storeId: string; timezone: string; currency: string; from: Date; to: Date; productId?: string | undefined }): Promise<{ rows: OrderPriceDay[]; capped: boolean }> {
    const productSql = input.productId ? Prisma.sql`AND li."productId" = ${input.productId}::uuid` : Prisma.empty;
    const rows = await prisma.$queryRaw<Array<{ variantId: string; productId: string; date: string; price: Prisma.Decimal; orders: bigint; firstLineId: string; variants: bigint }>>(Prisma.sql`
      WITH eligible AS (
        SELECT li."id", li."variantId", li."originalUnitPrice" AS price, o."id" AS order_id, o."shopifyCreatedAt" AS created
        FROM "Order" o
        JOIN "OrderLineItem" li ON li."orderId" = o."id"
        WHERE o."storeId" = ${input.storeId}::uuid AND o."sourceName" = 'web' AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."isB2B" = FALSE
          AND o."currencyCode" = ${input.currency} AND (o."presentmentCurrencyCode" IS NULL OR o."presentmentCurrencyCode" = o."currencyCode")
          AND o."shopifyCreatedAt" >= ${input.from} AND o."shopifyCreatedAt" < ${input.to}
          AND li."variantId" IS NOT NULL AND li."originalUnitPrice" > 0 ${productSql}
      ),
      several AS (
        SELECT "variantId", COUNT(DISTINCT order_id) AS orders
        FROM eligible GROUP BY "variantId" HAVING COUNT(DISTINCT price) > 1
      ),
      top AS (
        SELECT "variantId", COUNT(*) OVER () AS variants FROM several ORDER BY orders DESC, "variantId" LIMIT ${ORDER_PRICE_VARIANT_LIMIT}
      ),
      days AS (
        SELECT e."variantId", ${localDay(Prisma.sql`e.created`, input.timezone)} AS day, e.price, top.variants, COUNT(DISTINCT e.order_id) AS orders,
               (ARRAY_AGG(e."id"::text ORDER BY e.created ASC, e."id" ASC))[1] AS "firstLineId"
        FROM eligible e JOIN top ON top."variantId" = e."variantId"
        GROUP BY 1, 2, 3, 4
      )
      SELECT days."variantId", v."productId", to_char(days.day, 'YYYY-MM-DD') AS date, days.price, days.orders, days."firstLineId", days.variants
      FROM days JOIN "ProductVariant" v ON v."id" = days."variantId" AND v."storeId" = ${input.storeId}::uuid`);
    return {
      rows: rows.map((r) => ({ variantId: r.variantId, productId: r.productId, date: r.date, price: num(r.price), orders: num(r.orders), firstLineId: r.firstLineId })),
      capped: num(rows[0]?.variants) > ORDER_PRICE_VARIANT_LIMIT,
    };
  }

  /** Names, current price and stock item of the variants of one page. Deleted variants keep their history, so they are included. */
  async variants(storeId: string, variantIds: string[]) {
    if (variantIds.length === 0) return [];
    return prisma.productVariant.findMany({
      where: { storeId, id: { in: variantIds } },
      select: {
        id: true, title: true, price: true, inventoryPolicy: true, deletedAt: true, shopifyCreatedAt: true, productId: true,
        product: { select: { title: true } },
        inventoryItem: { select: { id: true, tracked: true, deletedAt: true } },
      },
    });
  }

  /**
   * What each variant earned per store-local day, from the stored line economics the Money statement also adds up. Nothing is
   * rebuilt here: a line without a current row is counted as still being prepared, never as free or as a sale without profit. A row
   * older than the order's newest refund is not current either. The order's own update time is not used: every sync moves it.
   */
  async variantDays(input: { storeId: string; timezone: string; currency: string; variantIds: string[]; from: Date; to: Date }): Promise<Map<string, Map<string, Omit<VariantDay, 'units' | 'refundedUnits'>>>> {
    const out = new Map<string, Map<string, Omit<VariantDay, 'units' | 'refundedUnits'>>>();
    if (input.variantIds.length === 0) return out;
    const rows = await prisma.$queryRaw<Array<{ variantId: string; date: string; lines: bigint; revenue: Prisma.Decimal | null; profit: Prisma.Decimal | null; pending: bigint; revenueUnknown: bigint; costUnknown: bigint; unplacedRefund: bigint; listTotal: Prisma.Decimal | null; discountTotal: Prisma.Decimal | null; noTotal: bigint }>>(Prisma.sql`
      WITH line AS (
        SELECT li."variantId", ${localDay(Prisma.sql`o."shopifyCreatedAt"`, input.timezone)} AS day, li."originalTotal",
               -- What the customer paid for the line: only for the discount, so it holds VAT when the listed price does.
               CASE WHEN ${orderDiscountNetSql(Prisma.sql`${input.storeId}::uuid`)} THEN ${lineNetTotalSql(Prisma.sql`li`, Prisma.sql`o."currencyCode"`)} ELSE li."discountedTotal" END AS net_total,
               f."revenueNet", f."cogsNet", f."currency",
               (f."id" IS NOT NULL
                 AND ${currentLineRuleSql(Prisma.sql`f`, Prisma.sql`${input.storeId}::uuid`)}
                 AND f."computedAt" >= CASE WHEN f."orderedAt" >= COALESCE(st."costsAffectedFrom", TIMESTAMP 'infinity') THEN st."costsChangedAt" ELSE TIMESTAMP 'epoch' END
                 AND f."computedAt" >= COALESCE(refund.updated, TIMESTAMP 'epoch')) AS ready,
               COALESCE(refund.unplaced, FALSE) AS refund_unplaced
        FROM "OrderLineItem" li
        JOIN "Order" o ON o."id" = li."orderId"
        LEFT JOIN "OrderLineEconomics" f ON f."orderLineItemId" = li."id" AND f."storeId" = o."storeId"
        LEFT JOIN "ProductEconomicsState" st ON st."storeId" = o."storeId"
        LEFT JOIN LATERAL (
          SELECT MAX(r."updatedAt") AS updated,
                 BOOL_OR((r."totalRefunded" IS NULL OR r."totalRefunded" <> 0) AND NOT EXISTS (SELECT 1 FROM "RefundLineItem" rl WHERE rl."refundId" = r."id")) AS unplaced
          FROM "Refund" r WHERE r."orderId" = o."id"
        ) refund ON TRUE
        WHERE o."storeId" = ${input.storeId}::uuid AND o."isTest" = FALSE AND o."cancelledAt" IS NULL
          AND li."variantId" = ANY(${input.variantIds}::uuid[]) AND o."shopifyCreatedAt" >= ${input.from} AND o."shopifyCreatedAt" <= ${input.to}
      ), judged AS (
        SELECT line.*, ready AND "revenueNet" IS NOT NULL AND "currency" = ${input.currency} AS revenue_known, ready AND "cogsNet" IS NOT NULL AS cost_known FROM line
      )
      SELECT "variantId", to_char(day, 'YYYY-MM-DD') AS date, COUNT(*) AS lines,
             SUM("revenueNet") FILTER (WHERE revenue_known) AS revenue,
             SUM("revenueNet" - "cogsNet") FILTER (WHERE revenue_known AND cost_known) AS profit,
             COUNT(*) FILTER (WHERE NOT ready) AS pending,
             COUNT(*) FILTER (WHERE ready AND NOT revenue_known) AS "revenueUnknown",
             COUNT(*) FILTER (WHERE ready AND NOT cost_known) AS "costUnknown",
             COUNT(*) FILTER (WHERE ready AND refund_unplaced) AS "unplacedRefund",
             SUM("originalTotal") AS "listTotal", SUM("originalTotal" - net_total) AS "discountTotal",
             COUNT(*) FILTER (WHERE "originalTotal" IS NULL OR net_total IS NULL) AS "noTotal"
      FROM judged GROUP BY 1, day`);
    for (const r of rows) {
      const pendingLines = num(r.pending);
      const revenueUnknownLines = num(r.revenueUnknown);
      const costUnknownLines = num(r.costUnknown);
      const unplacedRefundLines = num(r.unplacedRefund);
      const byDate = out.get(r.variantId) ?? new Map<string, Omit<VariantDay, 'units' | 'refundedUnits'>>();
      byDate.set(r.date, {
        netRevenue: pendingLines + revenueUnknownLines + unplacedRefundLines > 0 ? null : num(r.revenue),
        profit: pendingLines + revenueUnknownLines + unplacedRefundLines + costUnknownLines > 0 ? null : num(r.profit),
        pendingLines, revenueUnknownLines, costUnknownLines, unplacedRefundLines,
        listTotal: num(r.noTotal) > 0 ? null : num(r.listTotal),
        discountTotal: num(r.noTotal) > 0 ? null : num(r.discountTotal),
      });
      out.set(r.variantId, byDate);
    }
    return out;
  }

  /**
   * What became of the units ordered per variant and store-local day. Cancelled orders are counted here, and only here. A line
   * loses at most the units it had, however many reasons it has: cancelled, refunded or, with a courier, a parcel that came back.
   */
  async orderOutcomes(input: { storeId: string; timezone: string; variantIds: string[]; from: Date; to: Date; courierConnected: boolean }): Promise<Map<string, Map<string, OrderOutcomeDay>>> {
    const out = new Map<string, Map<string, OrderOutcomeDay>>();
    if (input.variantIds.length === 0) return out;
    const rows = await prisma.$queryRaw<Array<{ variantId: string; date: string; ordered: bigint; removed: bigint; lost: bigint }>>(Prisma.sql`
      WITH line AS (
        SELECT li."variantId", li."quantity", ${localDay(Prisma.sql`o."shopifyCreatedAt"`, input.timezone)} AS day,
               CASE WHEN o."cancelledAt" IS NOT NULL THEN li."quantity"
                 ELSE LEAST(li."quantity", (SELECT COALESCE(SUM(rl."quantity"), 0) FROM "RefundLineItem" rl WHERE rl."orderLineItemId" = li."id")) END AS removed,
               ${input.courierConnected ? PARCEL_CAME_BACK : Prisma.sql`FALSE`} AS came_back
        FROM "OrderLineItem" li
        JOIN "Order" o ON o."id" = li."orderId"
        WHERE o."storeId" = ${input.storeId}::uuid AND o."isTest" = FALSE
          AND li."variantId" = ANY(${input.variantIds}::uuid[]) AND o."shopifyCreatedAt" >= ${input.from} AND o."shopifyCreatedAt" <= ${input.to}
      )
      SELECT "variantId", to_char(day, 'YYYY-MM-DD') AS date, SUM("quantity") AS ordered, SUM(removed) AS removed,
             SUM(CASE WHEN came_back THEN "quantity" ELSE removed END) AS lost
      FROM line GROUP BY "variantId", day`);
    for (const r of rows) {
      const byDate = out.get(r.variantId) ?? new Map<string, OrderOutcomeDay>();
      byDate.set(r.date, { orderedUnits: num(r.ordered), removedUnits: num(r.removed), lostUnits: num(r.lost) });
      out.set(r.variantId, byDate);
    }
    return out;
  }

  /** Units ordered per store-local day: the whole store under the key null, and each of the given products. */
  async dailyUnits(input: { storeId: string; timezone: string; productIds: string[]; from: Date; to: Date }): Promise<Map<string | null, Map<string, number>>> {
    const rows = await prisma.$queryRaw<Array<{ productId: string | null; date: string; units: bigint }>>(Prisma.sql`
      WITH line AS (
        SELECT li."productId", li."quantity", ${localDay(Prisma.sql`o."shopifyCreatedAt"`, input.timezone)} AS day
        FROM "Order" o JOIN "OrderLineItem" li ON li."orderId" = o."id"
        WHERE o."storeId" = ${input.storeId}::uuid AND o."isTest" = FALSE AND o."cancelledAt" IS NULL
          AND o."shopifyCreatedAt" >= ${input.from} AND o."shopifyCreatedAt" <= ${input.to}
      )
      SELECT NULL::uuid AS "productId", to_char(day, 'YYYY-MM-DD') AS date, SUM("quantity") AS units FROM line GROUP BY day
      UNION ALL
      SELECT "productId", to_char(day, 'YYYY-MM-DD') AS date, SUM("quantity") AS units FROM line WHERE "productId" = ANY(${input.productIds}::uuid[]) GROUP BY "productId", day`);
    const out = new Map<string | null, Map<string, number>>();
    for (const r of rows) {
      const byDate = out.get(r.productId) ?? new Map<string, number>();
      byDate.set(r.date, num(r.units));
      out.set(r.productId, byDate);
    }
    return out;
  }
}
