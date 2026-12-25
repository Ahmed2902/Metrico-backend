import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import type { ShipmentKind, ShipmentStatus } from '../../generated/prisma/client.js';
import type { ProductEconomics } from '../business-performance/index.js';
import { currentLineRuleSql, lineRuleOf, orderDiscountNetSql, type LineRule } from '../feature-flags/index.js';
import { deriveOrderOutcome } from '../shipments/index.js';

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
  /** Credited orders that count as sales: every credited order except those the courier brought back. */
  orders: number;
  /** Every credited order, brought back or not. The platform counts these, so order value is compared on them. */
  creditedOrders: number;
  /** Credited orders the courier brought back (refused, or returned after delivery). Not in `orders`. */
  returnedOrders: number;
  /** Of `orders`, those whose parcel is still moving or in an exception, so their outcome is not final. */
  movingOrders: number;
  /** Sum of the totals of every credited order (the basis ad platforms report on). */
  orderValue: number;
  /** Sum of product net revenue over orders whose every line has it. Null when no order has it. */
  netRevenue: number | null;
  ordersWithNetRevenue: number;
  /** Why `netRevenue` may not be used at all: an order's rows are being rebuilt after a switch of the line rule, or a line cannot be read (docs/ORDER_DISCOUNTS.md, docs/SALES_WITHOUT_TAX.md). */
  unknownRevenue?: 'RECALCULATING' | 'TAX_NOT_READ' | 'UNREADABLE_LINES' | null;
}

/** The reason that is given when several apply. */
export const REASON_ORDER = ['RECALCULATING', 'TAX_NOT_READ', 'UNREADABLE_LINES'] as const;

/** True for a stored row worked out with the rule the store's switch asks for now. `f` is "OrderLineEconomics". */
const currentRule = (storeId: string) => Prisma.sql`${currentLineRuleSql(Prisma.sql`f`, Prisma.sql`${storeId}::uuid`)}`;

/** Read-only queries behind break-even for the Ads screen and the ad rules (AHM-249). Genuine orders only: no test, no cancelled. */
export class BreakEvenRepository {
  /** When the store's return default last changed, so inputs worked out with the other value are never kept. */
  async returnSettingStamp(storeId: string): Promise<string> {
    const row = await prisma.returnSetting.findUnique({ where: { storeId }, select: { backInStockUnlessLost: true, updatedAt: true } });
    return row ? `${row.backInStockUnlessLost}:${row.updatedAt.getTime()}` : 'off';
  }

  /** The store's line rule, so that inputs kept for a minute are never used after a switch. */
  lineRule(storeId: string): Promise<LineRule> {
    return lineRuleOf(storeId);
  }

  /**
   * Per product over a window: the sums of the canonical per-line economics (AHM-241) for lines whose revenue and cost are both
   * known, plus the revenue of every line with a known revenue (the weight). Rows older than the store's last cost change
   * that reaches them are left out, so a stale row never stands in for a current cost. A row of the other line rule is never
   * added up either, but it is counted (`recalculatingLines`): until it is rebuilt the product is unknown, not smaller.
   */
  async productEconomics(storeId: string, from: Date, to: Date): Promise<ProductEconomics[]> {
    const current = currentRule(storeId);
    const rows = await prisma.$queryRaw<
      Array<{ productId: string; lines: bigint; knownLines: bigint; revenue: Prisma.Decimal | null; cogs: Prisma.Decimal | null; weightRevenue: Prisma.Decimal | null; recalculatingLines: bigint; unreadableLines: bigint; taxNotReadLines: bigint }>
    >(Prisma.sql`
      SELECT f."productId",
             COUNT(*) AS "lines",
             COUNT(*) FILTER (WHERE ${current} AND f."revenueNet" IS NOT NULL AND f."cogsNet" IS NOT NULL) AS "knownLines",
             SUM(f."revenueNet") FILTER (WHERE ${current} AND f."revenueNet" IS NOT NULL AND f."cogsNet" IS NOT NULL) AS "revenue",
             SUM(f."cogsNet") FILTER (WHERE ${current} AND f."revenueNet" IS NOT NULL AND f."cogsNet" IS NOT NULL) AS "cogs",
             SUM(f."revenueNet") FILTER (WHERE ${current} AND f."revenueNet" IS NOT NULL) AS "weightRevenue",
             COUNT(*) FILTER (WHERE NOT (${current})) AS "recalculatingLines",
             COUNT(*) FILTER (WHERE ${current} AND f."discountNet" AND f."revenueNet" IS NULL) AS "unreadableLines",
             COUNT(*) FILTER (WHERE ${current} AND f."taxNotRead") AS "taxNotReadLines"
      FROM "OrderLineEconomics" f
      JOIN "Order" o ON o."id" = f."orderId"
      LEFT JOIN "ProductEconomicsState" st ON st."storeId" = f."storeId"
      WHERE f."storeId" = ${storeId}::uuid
        AND f."productId" IS NOT NULL
        AND f."orderedAt" BETWEEN ${from} AND ${to}
        AND o."isTest" = FALSE AND o."cancelledAt" IS NULL
        AND (NOT (${current}) OR f."computedAt" >= CASE WHEN f."orderedAt" >= COALESCE(st."costsAffectedFrom", TIMESTAMP 'infinity') THEN st."costsChangedAt" ELSE TIMESTAMP 'epoch' END)
      GROUP BY f."productId"`);
    return rows.map((r) => ({ productId: r.productId, lines: num(r.lines), knownLines: num(r.knownLines), revenue: num(r.revenue), cogs: num(r.cogs), weightRevenue: num(r.weightRevenue), recalculatingLines: num(r.recalculatingLines), unreadableLines: num(r.unreadableLines), ...(num(r.taxNotReadLines) > 0 ? { taxNotReadLines: num(r.taxNotReadLines) } : {}) }));
  }

  /**
   * Return loss per product over a window (AHM-266): each order's recognised return-loss costs (a courier's return fee, or
   * a cost the merchant entered) shared over the order's lines by their net revenue, then summed per product. Costs the
   * order's currency only. A cost that is not confirmed yet is not counted, and an order whose lines have no revenue
   * figure has nothing to share it over, so it is left out rather than spread by a guess. Only rows of the store's current
   * line rule are shared over; while others wait to be rebuilt the service uses none of this.
   */
  async productReturnLoss(storeId: string, from: Date, to: Date): Promise<Map<string, number>> {
    // With the switch on a line can end a cent below 0 (a partial refund within rounding). Such a line carries no share, or the shares of a tiny order would explode.
    const net = Prisma.sql`CASE WHEN ${orderDiscountNetSql(Prisma.sql`${storeId}::uuid`)} THEN GREATEST(f."revenueNet", 0) ELSE f."revenueNet" END`;
    const rows = await prisma.$queryRaw<Array<{ productId: string; returnLoss: Prisma.Decimal | null }>>(Prisma.sql`
      SELECT f."productId",
             SUM(c."total" * (${net}) / NULLIF(r."revenue", 0)) AS "returnLoss"
      FROM "OrderLineEconomics" f
      JOIN "Order" o ON o."id" = f."orderId"
      JOIN (
        SELECT "orderId", "currencyCode", SUM("amount") AS "total"
        FROM "ReturnLossCost"
        WHERE "storeId" = ${storeId}::uuid AND "confirmedAt" IS NOT NULL
        GROUP BY "orderId", "currencyCode"
      ) c ON c."orderId" = f."orderId" AND c."currencyCode" = f."currency"
      JOIN (
        SELECT "orderId", SUM(${net}) AS "revenue" FROM "OrderLineEconomics" f WHERE f."storeId" = ${storeId}::uuid AND f."revenueNet" IS NOT NULL AND ${currentRule(storeId)} GROUP BY f."orderId"
      ) r ON r."orderId" = f."orderId"
      WHERE f."storeId" = ${storeId}::uuid
        AND f."productId" IS NOT NULL AND f."revenueNet" IS NOT NULL
        AND ${currentRule(storeId)}
        AND f."orderedAt" BETWEEN ${from} AND ${to}
        AND o."isTest" = FALSE AND o."cancelledAt" IS NULL
      GROUP BY f."productId"`);
    return new Map(rows.map((r) => [r.productId, num(r.returnLoss)]));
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
   *
   * What the courier did with an order matters (AHM-266). An order that came back (refused and sent back, or delivered and
   * then returned by the customer) is not a sale: it is left out of `orders` and `netRevenue` and counted in
   * `returnedOrders`. An order still moving is kept, and counted in `movingOrders` so the caller can say how much of the
   * result is not final. `orderValue` and `creditedOrders` stay on every credited order, because that is the basis the
   * platform reports on and the two are compared.
   */
  async attributedResults(storeId: string, from: Date, to: Date, currency: string): Promise<AttributedResultRow[]> {
    const rows = await prisma.$queryRaw<
      Array<{
        provider: string | null;
        campaignExternalId: string | null;
        adGroupExternalId: string | null;
        adExternalId: string | null;
        orderValue: Prisma.Decimal | null;
        netRevenue: Prisma.Decimal | null;
        unknownRevenue: 'RECALCULATING' | 'TAX_NOT_READ' | 'UNREADABLE_LINES' | null;
        shipments: Array<{ kind: string; status: string; successor: string | null }>;
      }>
    >(Prisma.sql`
      SELECT e."provider",
             e."touches" -> e."winningIndex" ->> 'campaignExternalId' AS "campaignExternalId",
             e."touches" -> e."winningIndex" ->> 'adGroupExternalId' AS "adGroupExternalId",
             e."touches" -> e."winningIndex" ->> 'adExternalId' AS "adExternalId",
             o."currentTotalAmount" AS "orderValue",
             (SELECT CASE WHEN COUNT(*) = 0 OR COUNT(*) FILTER (WHERE f."revenueNet" IS NULL OR NOT (${currentRule(storeId)})) > 0 THEN NULL ELSE SUM(f."revenueNet") END
                FROM "OrderLineEconomics" f WHERE f."orderId" = o."id" AND f."storeId" = ${storeId}::uuid) AS "netRevenue",
             -- A row of the other line rule is being rebuilt. With the switch on, so is an order with no rows, and a null row is a line that cannot be read.
             (SELECT CASE WHEN COUNT(*) FILTER (WHERE NOT (${currentRule(storeId)})) > 0 THEN 'RECALCULATING'
                          WHEN NOT ${orderDiscountNetSql(Prisma.sql`${storeId}::uuid`)} THEN NULL
                          WHEN COUNT(*) = 0 AND EXISTS (SELECT 1 FROM "OrderLineItem" li WHERE li."orderId" = o."id") THEN 'RECALCULATING'
                          WHEN COUNT(*) FILTER (WHERE f."taxNotRead") > 0 THEN 'TAX_NOT_READ'
                          WHEN COUNT(*) FILTER (WHERE f."revenueNet" IS NULL) > 0 THEN 'UNREADABLE_LINES' END
                FROM "OrderLineEconomics" f WHERE f."orderId" = o."id" AND f."storeId" = ${storeId}::uuid) AS "unknownRevenue",
             (SELECT COALESCE(json_agg(json_build_object('kind', s."kind"::text, 'status', s."status"::text, 'successor', s."successorShipmentId")), '[]'::json)
                FROM "CourierShipment" s WHERE s."linkedOrderId" = o."id") AS "shipments"
      FROM "OrderAttributionEvidence" e
      JOIN "Order" o ON o."id" = e."orderId"
      WHERE e."storeId" = ${storeId}::uuid AND e."supersededAt" IS NULL AND e."state" = 'ATTRIBUTED' AND e."paid" = TRUE
        AND e."winningIndex" IS NOT NULL
        AND o."shopifyCreatedAt" BETWEEN ${from} AND ${to} AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."currencyCode" = ${currency}`);

    const groups = new Map<string, AttributedResultRow>();
    for (const row of rows) {
      const key = [row.provider, row.campaignExternalId, row.adGroupExternalId, row.adExternalId].join('|');
      const group =
        groups.get(key) ??
        { provider: row.provider, campaignExternalId: row.campaignExternalId, adGroupExternalId: row.adGroupExternalId, adExternalId: row.adExternalId, orders: 0, creditedOrders: 0, returnedOrders: 0, movingOrders: 0, orderValue: 0, netRevenue: null, ordersWithNetRevenue: 0, unknownRevenue: null };
      groups.set(key, group);
      group.creditedOrders += 1;
      group.orderValue += num(row.orderValue);
      const shipments = (row.shipments ?? []).map((s) => ({ kind: s.kind as ShipmentKind, status: s.status as ShipmentStatus, successorShipmentId: s.successor }));
      const { outcome, customerReturn } = deriveOrderOutcome(shipments);
      if (outcome === 'RETURNED' || customerReturn === 'COMPLETED') {
        group.returnedOrders += 1;
        continue;
      }
      group.orders += 1;
      if (outcome === 'IN_PROGRESS' || outcome === 'FAILED') group.movingOrders += 1;
      group.unknownRevenue = REASON_ORDER.find((reason) => reason === row.unknownRevenue || reason === group.unknownRevenue) ?? null;
      if (row.netRevenue !== null) {
        group.ordersWithNetRevenue += 1;
        group.netRevenue = (group.netRevenue ?? 0) + num(row.netRevenue);
      }
    }
    return [...groups.values()];
  }
}

export const breakEvenRepository = new BreakEvenRepository();
