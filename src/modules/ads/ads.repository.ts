import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { currentLineRuleSql, orderDiscountNetSql } from '../feature-flags/index.js';
import type { AdsProvider } from './ads-labels.js';
import { MIN_MAPPING_CONFIDENCE } from './break-even.repository.js';

const num = (v: Prisma.Decimal | string | number | bigint | null) => (v === null ? 0 : Number(v));

export interface FirstPartyResultRow {
  provider: string | null;
  orders: number;
  revenue: number;
}

export interface RegionRow {
  regionKey: string | null;
  orders: number;
  revenue: number;
}

export interface CourierRegionRow {
  regionKey: string | null;
  shipments: number;
  delivered: number;
  returned: number;
  failed: number;
}

export interface TrendRow {
  date: string;
  currency: string | null;
  spend: number;
  impressions: number;
  clicks: number;
  /** Null when no row of the day reports conversions, so "not reported" is never read as 0. */
  conversions: number | null;
  conversionValue: number | null;
}

/** One ad's day, with what the board needs beyond the daily totals. */
export interface AdFactRow {
  accountId: string;
  adId: string | null;
  date: string;
  currency: string | null;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number | null;
  conversionValue: number | null;
  frequency: number | null;
  providerMetrics: Prisma.JsonValue | null;
}

export interface CreditedBasketRow {
  provider: string | null;
  orders: number;
  /** Null when an order of the group has no such figure yet, so a sum is never short without saying so. */
  units: number | null;
  subtotal: number | null;
  discounts: number | null;
}

/** Whether the campaign an order is credited to advertises the product sold. NOT_KNOWN: the campaign is not synced, or no product is linked to it. */
export type ProductSalesMatch = 'MATCHED' | 'MISMATCHED' | 'NO_TAG' | 'NOT_KNOWN';
export interface ProductSalesRow {
  productId: string;
  title: string;
  match: ProductSalesMatch;
  /** Null when a line behind it waits to be rebuilt after a switch of the line rule, or (switch on) cannot be read. */
  sales: number | null;
  /** Lines whose net sales are not known yet; not in `sales`. */
  unknownLines: number;
  /** Of those, the ones that wait to be rebuilt. */
  recalculatingLines: number;
}

export interface CampaignTypeRow {
  campaignType: string | null;
  currency: string | null;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number | null;
  conversionValue: number | null;
  date: string;
  campaignIds: string[];
}

/** The orders of a read: those placed between two instants, or the ones handed in (a store whose sales count on delivery). */
const ordersIn = (from: Date, to: Date, orderIds?: readonly string[]) => (orderIds ? Prisma.sql`o."id" = ANY(${[...orderIds]}::uuid[])` : Prisma.sql`o."shopifyCreatedAt" BETWEEN ${from} AND ${to}`);

/** Read-only queries for the Ads screen (AHM-194). Orders are genuine ones: no test, no cancelled, store currency. */
export class AdsRepository {
  storeSettings(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
  }

  /** The selected ad accounts with what the last sync stored about their funds, and their spend in their own currency (AHM-298). */
  async accountFunds(storeId: string, accountIds: string[], from: Date, to: Date) {
    const [accounts, spend] = await Promise.all([
      prisma.advertisingAccount.findMany({
        where: { storeId, id: { in: accountIds } },
        select: { id: true, providerEntityId: true, provider: true, name: true, currency: true, providerData: true, lastSyncedAt: true },
      }),
      prisma.advertisingDailyMetric.groupBy({
        by: ['accountId', 'currency'],
        // Google Ads stores the account total; the other platforms are summed from their ads, as everywhere else.
        where: { accountId: { in: accountIds }, account: { storeId }, date: { gte: from, lte: to }, OR: [{ account: { provider: 'GOOGLE_ADS' }, level: 'ACCOUNT' }, { account: { provider: { not: 'GOOGLE_ADS' } }, level: 'AD' }] },
        _sum: { spend: true },
      }),
    ]);
    return accounts.map((a) => ({ ...a, spendInWindow: num(spend.find((r) => r.accountId === a.id && r.currency === a.currency)?._sum.spend ?? null) }));
  }

  /**
   * Orders credited to an ad channel by the first-party attribution evidence (current version only, paid touches),
   * and how many of the period's orders have any evidence at all, so a thin result is visible as thin.
   */
  async firstPartyResults(storeId: string, from: Date, to: Date, currency: string, orderIds?: readonly string[]) {
    const [rows, coverage] = await Promise.all([
      prisma.$queryRaw<Array<{ provider: string | null; orders: bigint; revenue: Prisma.Decimal | null }>>(Prisma.sql`
        SELECT e."provider" AS provider, COUNT(*) AS orders, COALESCE(SUM(o."currentTotalAmount"), 0) AS revenue
        FROM "OrderAttributionEvidence" e
        JOIN "Order" o ON o."id" = e."orderId"
        WHERE e."storeId" = ${storeId}::uuid AND e."supersededAt" IS NULL AND e."state" = 'ATTRIBUTED' AND e."paid" = TRUE
          AND ${ordersIn(from, to, orderIds)} AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."currencyCode" = ${currency}
        GROUP BY e."provider"`),
      prisma.$queryRaw<Array<{ total: bigint; with_evidence: bigint }>>(Prisma.sql`
        SELECT COUNT(*) AS total,
               COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM "OrderAttributionEvidence" e WHERE e."orderId" = o."id" AND e."supersededAt" IS NULL)) AS with_evidence
        FROM "Order" o
        WHERE o."storeId" = ${storeId}::uuid AND ${ordersIn(from, to, orderIds)} AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."currencyCode" = ${currency}`),
    ]);
    return {
      rows: rows.map((r): FirstPartyResultRow => ({ provider: r.provider, orders: num(r.orders), revenue: num(r.revenue) })),
      totalOrders: num(coverage[0]?.total ?? 0n),
      ordersWithEvidence: num(coverage[0]?.with_evidence ?? 0n),
    };
  }

  /**
   * Orders the first-party evidence credits to a platform whose forward shipment was delivered, with their order value. The same
   * order filters as `firstPartyResults`, so the three columns (platform, store, delivered) describe the same orders.
   */
  async deliveredByProvider(storeId: string, from: Date, to: Date, currency: string) {
    const rows = await prisma.$queryRaw<Array<{ provider: string | null; orders: bigint; revenue: Prisma.Decimal | null }>>(Prisma.sql`
      SELECT e."provider" AS provider, COUNT(*) AS orders, COALESCE(SUM(o."currentTotalAmount"), 0) AS revenue
      FROM "OrderAttributionEvidence" e
      JOIN "Order" o ON o."id" = e."orderId"
      WHERE e."storeId" = ${storeId}::uuid AND e."supersededAt" IS NULL AND e."state" = 'ATTRIBUTED' AND e."paid" = TRUE
        AND EXISTS (SELECT 1 FROM "CourierShipment" s WHERE s."linkedOrderId" = o."id" AND s."storeId" = o."storeId" AND s."kind" = 'FORWARD' AND s."status" = 'DELIVERED' AND s."successorShipmentId" IS NULL)
        AND o."shopifyCreatedAt" BETWEEN ${from} AND ${to} AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."currencyCode" = ${currency}
      GROUP BY e."provider"`);
    return rows.map((r): FirstPartyResultRow => ({ provider: r.provider, orders: num(r.orders), revenue: num(r.revenue) }));
  }

  /** Units, product revenue and discounts of the orders `firstPartyResults` credits to a platform. */
  async creditedBaskets(storeId: string, from: Date, to: Date, currency: string): Promise<CreditedBasketRow[]> {
    const rows = await prisma.$queryRaw<Array<{ provider: string | null; orders: bigint; units: bigint | null; subtotal: Prisma.Decimal | null; discounts: Prisma.Decimal | null }>>(Prisma.sql`
      SELECT e."provider" AS provider, COUNT(*) AS orders,
             CASE WHEN COUNT(o."currentSubtotalLineItemsQuantity") = COUNT(*) THEN SUM(o."currentSubtotalLineItemsQuantity") END AS units,
             CASE WHEN COUNT(o."currentSubtotalAmount") = COUNT(*) THEN SUM(o."currentSubtotalAmount") END AS subtotal,
             CASE WHEN COUNT(o."currentTotalDiscountsAmount") = COUNT(*) THEN SUM(o."currentTotalDiscountsAmount") END AS discounts
      FROM "OrderAttributionEvidence" e
      JOIN "Order" o ON o."id" = e."orderId"
      WHERE e."storeId" = ${storeId}::uuid AND e."supersededAt" IS NULL AND e."state" = 'ATTRIBUTED' AND e."paid" = TRUE
        AND o."shopifyCreatedAt" BETWEEN ${from} AND ${to} AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."currencyCode" = ${currency}
      GROUP BY e."provider"`);
    const nullable = (v: Prisma.Decimal | bigint | null) => (v === null ? null : num(v));
    return rows.map((r) => ({ provider: r.provider, orders: num(r.orders), units: nullable(r.units), subtotal: nullable(r.subtotal), discounts: nullable(r.discounts) }));
  }

  /** Net sales per product of the orders `firstPartyResults` credits to an ad, by whether the winning campaign advertises the product (AHM-317). */
  async productSales(storeId: string, from: Date, to: Date, currency: string, orderIds?: readonly string[]): Promise<ProductSalesRow[]> {
    const switchedOn = orderDiscountNetSql(Prisma.sql`${storeId}::uuid`);
    const current = currentLineRuleSql(Prisma.sql`f`, Prisma.sql`${storeId}::uuid`);
    const rows = await prisma.$queryRaw<Array<{ productId: string; title: string; match: ProductSalesMatch; sales: Prisma.Decimal | null; unknownLines: bigint; recalculatingLines: bigint; discountNet: boolean }>>(Prisma.sql`
      WITH credited AS (
        SELECT e."orderId",
               CASE e."provider" WHEN 'INSTAGRAM' THEN 'META' WHEN 'GOOGLE' THEN 'GOOGLE_ADS' ELSE e."provider" END AS provider,
               NULLIF(e."touches" -> e."winningIndex" ->> 'campaignExternalId', '') AS campaign
        FROM "OrderAttributionEvidence" e
        JOIN "Order" o ON o."id" = e."orderId"
        WHERE e."storeId" = ${storeId}::uuid AND e."supersededAt" IS NULL AND e."state" = 'ATTRIBUTED' AND e."paid" = TRUE
          AND ${ordersIn(from, to, orderIds)} AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."currencyCode" = ${currency}
      ), advertised AS (
        SELECT DISTINCT acc."provider"::text AS provider, c."providerEntityId" AS campaign, pm."productId"
        FROM "AdvertisingProductMapping" pm
        JOIN "AdvertisingAd" a ON a."id" = pm."adId"
        JOIN "AdvertisingCampaign" c ON c."id" = a."campaignId"
        JOIN "AdvertisingAccount" acc ON acc."id" = a."accountId"
        WHERE acc."storeId" = ${storeId}::uuid
          AND pm."validFrom" <= NOW() AND (pm."validUntil" IS NULL OR pm."validUntil" > NOW())
          AND (pm."isMerchantConfirmed" = TRUE OR pm."confidence" >= ${MIN_MAPPING_CONFIDENCE})
      ), lines AS (
        -- A row of the other line rule is not a figure of today: it is counted as unknown, never added up.
        SELECT f."productId", ${current} AS is_current,
               CASE WHEN ${current} THEN f."revenueNet" END AS revenue,
               CASE WHEN cr.campaign IS NULL THEN 'NO_TAG'
                    WHEN EXISTS (SELECT 1 FROM advertised ad WHERE ad.provider = cr.provider AND ad.campaign = cr.campaign AND ad."productId" = f."productId") THEN 'MATCHED'
                    WHEN EXISTS (SELECT 1 FROM advertised ad WHERE ad.provider = cr.provider AND ad.campaign = cr.campaign) THEN 'MISMATCHED'
                    ELSE 'NOT_KNOWN' END AS match
        FROM credited cr
        JOIN "OrderLineEconomics" f ON f."orderId" = cr."orderId" AND f."storeId" = ${storeId}::uuid
        WHERE f."productId" IS NOT NULL
      )
      SELECT l."productId", p."title", l.match, SUM(l.revenue) AS sales, COUNT(*) FILTER (WHERE l.revenue IS NULL) AS "unknownLines",
             COUNT(*) FILTER (WHERE NOT l.is_current) AS "recalculatingLines", ${switchedOn} AS "discountNet"
      FROM lines l JOIN "Product" p ON p."id" = l."productId"
      GROUP BY 1, 2, 3`);
    return rows.map((r) => {
      const unknownLines = num(r.unknownLines);
      const recalculatingLines = num(r.recalculatingLines);
      return { productId: r.productId, title: r.title, match: r.match, sales: recalculatingLines > 0 || (r.discountNet && unknownLines > 0) ? null : num(r.sales), unknownLines, recalculatingLines };
    });
  }

  /** Ad-level days, for frequency, the funnel steps and the fatigue check. */
  async adFacts(accountIds: string[], from: Date, to: Date): Promise<AdFactRow[]> {
    if (accountIds.length === 0) return [];
    const rows = await prisma.advertisingDailyMetric.findMany({
      where: { accountId: { in: accountIds }, level: 'AD', date: { gte: from, lte: to } },
      select: { accountId: true, adId: true, date: true, currency: true, spend: true, impressions: true, clicks: true, conversions: true, conversionValue: true, frequency: true, providerMetrics: true },
    });
    return rows.map((r) => ({
      accountId: r.accountId,
      adId: r.adId,
      date: r.date.toISOString().slice(0, 10),
      currency: r.currency,
      spend: num(r.spend),
      impressions: num(r.impressions),
      clicks: num(r.clicks),
      conversions: r.conversions === null ? null : num(r.conversions),
      conversionValue: r.conversionValue === null ? null : num(r.conversionValue),
      frequency: r.frequency === null ? null : num(r.frequency),
      providerMetrics: r.providerMetrics,
    }));
  }

  /** Orders and order value per region key. Orders with no region row come back under a null key. */
  async ordersByRegion(storeId: string, from: Date, to: Date, currency: string): Promise<RegionRow[]> {
    const rows = await prisma.$queryRaw<Array<{ region_key: string | null; orders: bigint; revenue: Prisma.Decimal | null }>>(Prisma.sql`
      SELECT r."regionKey" AS region_key, COUNT(*) AS orders, COALESCE(SUM(o."currentTotalAmount"), 0) AS revenue
      FROM "Order" o
      LEFT JOIN "OrderRegion" r ON r."orderId" = o."id"
      WHERE o."storeId" = ${storeId}::uuid AND o."shopifyCreatedAt" BETWEEN ${from} AND ${to} AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."currencyCode" = ${currency}
      GROUP BY r."regionKey"`);
    return rows.map((r) => ({ regionKey: r.region_key, orders: num(r.orders), revenue: num(r.revenue) }));
  }

  async courierConnected(storeId: string): Promise<boolean> {
    return (await prisma.courierConnection.count({ where: { storeId, status: 'ACTIVE' } })) > 0;
  }

  /** Delivery outcomes of forward shipments linked to orders in the window, by the order's region. */
  async courierOutcomesByRegion(storeId: string, from: Date, to: Date): Promise<CourierRegionRow[]> {
    const rows = await prisma.$queryRaw<Array<{ region_key: string | null; shipments: bigint; delivered: bigint; returned: bigint; failed: bigint }>>(Prisma.sql`
      SELECT r."regionKey" AS region_key,
             COUNT(*) AS shipments,
             COUNT(*) FILTER (WHERE s."status" = 'DELIVERED') AS delivered,
             COUNT(*) FILTER (WHERE s."status" IN ('RETURN_IN_PROGRESS', 'RETURNED') OR (s."status" = 'DELIVERY_FAILED' AND back.found)) AS returned,
             COUNT(*) FILTER (WHERE s."status" = 'DELIVERY_FAILED' AND NOT back.found) AS failed
      FROM "CourierShipment" s
      -- The way back can be a parcel of its own. The first one then stays "failed", and the order did come back.
      CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM "CourierShipment" b WHERE b."storeId" = s."storeId" AND b."linkedOrderId" = s."linkedOrderId"
        AND b."kind" = 'RETURN_TO_SENDER' AND b."status" <> 'CANCELLED' AND b."successorShipmentId" IS NULL) AS found) back
      JOIN "Order" o ON o."id" = s."linkedOrderId" AND o."storeId" = s."storeId"
      LEFT JOIN "OrderRegion" r ON r."orderId" = o."id"
      WHERE s."storeId" = ${storeId}::uuid AND s."kind" = 'FORWARD' AND s."status" <> 'CANCELLED' AND s."successorShipmentId" IS NULL
        AND o."shopifyCreatedAt" BETWEEN ${from} AND ${to} AND o."isTest" = FALSE
      GROUP BY r."regionKey"`);
    return rows.map((r) => ({ regionKey: r.region_key, shipments: num(r.shipments), delivered: num(r.delivered), returned: num(r.returned), failed: num(r.failed) }));
  }

  /**
   * One row per day and currency for one platform's accounts, at the level that carries the whole account's delivery
   * without double counting (Google keeps an ACCOUNT level; Meta and TikTok are summed from their ads, the same as the
   * Money screen's ad-spend line).
   */
  async dailyTrend(accountIds: string[], level: 'ACCOUNT' | 'AD', from: Date, to: Date): Promise<TrendRow[]> {
    if (accountIds.length === 0) return [];
    const where = { accountId: { in: accountIds }, level, date: { gte: from, lte: to } };
    // A sum leaves out the rows without a value. A day with sales whose value was not sent has no known value.
    const missing = prisma.advertisingDailyMetric.groupBy({ by: ['date', 'currency'], where: { ...where, conversionValue: null, conversions: { gt: 0 } } });
    const rows = await prisma.advertisingDailyMetric.groupBy({
      by: ['date', 'currency'],
      where,
      _sum: { spend: true, impressions: true, clicks: true, conversions: true, conversionValue: true },
      orderBy: { date: 'asc' },
    });
    const withoutValue = new Set((await missing).map((r) => `${r.date.getTime()}|${r.currency}`));
    return rows.map((r) => ({
      date: r.date.toISOString().slice(0, 10),
      currency: r.currency,
      spend: num(r._sum.spend),
      impressions: num(r._sum.impressions),
      clicks: num(r._sum.clicks),
      conversions: r._sum.conversions === null ? null : num(r._sum.conversions),
      conversionValue: r._sum.conversionValue === null || withoutValue.has(`${r.date.getTime()}|${r.currency}`) ? null : num(r._sum.conversionValue),
    }));
  }

  /** Spend and views of each day and currency by what each campaign is for: its objective on Meta and TikTok, its type on Google. From the same rows as `dailyTrend`; Google keeps campaign rows for every kind of campaign. */
  async campaignAims(accountIds: string[], provider: AdsProvider, from: Date, to: Date): Promise<Array<{ aim: string | null; date: string; currency: string | null; spend: number; impressions: number }>> {
    if (accountIds.length === 0) return [];
    const google = provider === 'GOOGLE_ADS';
    const rows = await prisma.$queryRaw<Array<{ aim: string | null; date: Date; currency: string | null; spend: Prisma.Decimal | null; impressions: bigint | null }>>(Prisma.sql`
      SELECT ${google ? Prisma.sql`c."campaignType"` : Prisma.sql`c."objective"`} AS aim, m."date", m."currency", SUM(m."spend") AS spend, SUM(m."impressions") AS impressions
      FROM "AdvertisingDailyMetric" m
      LEFT JOIN "AdvertisingCampaign" c ON c."id" = m."campaignId"
      WHERE m."accountId" = ANY(${accountIds}::uuid[]) AND m."level" = ${google ? 'CAMPAIGN' : 'AD'}::"AdvertisingMetricLevel" AND m."date" BETWEEN ${from} AND ${to}
      GROUP BY 1, 2, 3`);
    return rows.map((r) => ({ aim: r.aim, date: r.date.toISOString().slice(0, 10), currency: r.currency, spend: num(r.spend), impressions: num(r.impressions) }));
  }

  /** Campaign-level totals of each day grouped by the platform's campaign type (Google: Search, Shopping, Performance Max, Video...). */
  async campaignTypeTotals(accountIds: string[], from: Date, to: Date): Promise<CampaignTypeRow[]> {
    if (accountIds.length === 0) return [];
    const rows = await prisma.$queryRaw<
      Array<{ campaign_type: string | null; currency: string | null; spend: Prisma.Decimal | null; impressions: bigint | null; clicks: bigint | null; conversions: Prisma.Decimal | null; conversion_value: Prisma.Decimal | null; date: Date; campaigns: string[] | null }>
    >(Prisma.sql`
      SELECT c."campaignType" AS campaign_type, m."currency" AS currency,
             SUM(m."spend") AS spend, SUM(m."impressions") AS impressions, SUM(m."clicks") AS clicks,
             SUM(m."conversions") AS conversions, CASE WHEN COUNT(*) FILTER (WHERE m."conversionValue" IS NULL AND m."conversions" > 0) = 0 THEN SUM(m."conversionValue") END AS conversion_value,
             m."date", ARRAY_AGG(DISTINCT m."campaignId"::text) FILTER (WHERE m."campaignId" IS NOT NULL) AS campaigns
      FROM "AdvertisingDailyMetric" m
      LEFT JOIN "AdvertisingCampaign" c ON c."id" = m."campaignId"
      WHERE m."accountId" = ANY(${accountIds}::uuid[]) AND m."level" = 'CAMPAIGN' AND m."date" BETWEEN ${from} AND ${to}
      GROUP BY c."campaignType", m."currency", m."date"`);
    return rows.map((r) => ({
      campaignType: r.campaign_type,
      currency: r.currency,
      spend: num(r.spend),
      impressions: num(r.impressions),
      clicks: num(r.clicks),
      conversions: r.conversions === null ? null : num(r.conversions),
      conversionValue: r.conversion_value === null ? null : num(r.conversion_value),
      date: r.date.toISOString().slice(0, 10),
      campaignIds: r.campaigns ?? [],
    }));
  }
}
