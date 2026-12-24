import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import type { AttributionRow, DeviceFunnelRow, FunnelRow, RawSession, RawTimelineEvent } from './storefront.model.js';
import type { CampaignFunnelRead } from './funnel-chain.js';

const num = (v: bigint | number | Prisma.Decimal | null | undefined) => Number(v ?? 0);

/** The only columns of a session and of a touch that are ever read for these APIs. */
const TOUCH_SELECT = {
  ordinal: true, eventAt: true, acquisitionChannel: true, acquisitionProvider: true, acquisitionPaid: true, acquisitionBasis: true,
  landingPageUrl: true, referrerUrl: true, utmSource: true, utmMedium: true, utmCampaign: true,
  metaClickId: true, googleClickId: true, googleBraidedClickId: true, googleWebBraidedClickId: true, tiktokClickId: true,
  metaCampaignExternalId: true, metaAdSetExternalId: true, metaAdExternalId: true,
  tiktokCampaignExternalId: true, tiktokAdGroupExternalId: true, tiktokAdExternalId: true,
} as const;
const SESSION_SELECT = {
  id: true, deviceClass: true, startedAt: true, endedAt: true, eventCount: true, pageViewCount: true, productViewCount: true, collectionViewCount: true,
  searchCount: true, addToCartCount: true, cartViewCount: true, checkoutProgressCount: true, checkoutStartedAt: true, checkoutCompletedAt: true,
  orderId: true, orderLinkStatus: true, landingPageUrl: true, initialReferrerUrl: true, dataQualityFlags: true,
  touches: { orderBy: { ordinal: 'asc' as const }, select: TOUCH_SELECT },
} satisfies Prisma.StorefrontSessionSelect;

export interface SessionListFilter {
  from: Date;
  to: Date;
  channel?: string;
  provider?: string;
  checkoutCompleted?: boolean;
  purchased?: boolean;
  page: number;
  limit: number;
}

/** Read-only queries behind the storefront funnel, sessions and attribution APIs (AHM-236). */
export class StorefrontRepository {
  storeSettings(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
  }

  /** Sessions by store-local day and the acquisition of their first touch, with each funnel stage counted once per session. */
  async funnelRows(storeId: string, from: Date, to: Date, timeZone: string): Promise<FunnelRow[]> {
    const rows = await prisma.$queryRaw<
      Array<{ day: string; channel: string | null; provider: string | null; paid: boolean | null; sessions: bigint; pv: bigint; atc: bigint; cv: bigint; cs: bigint; cc: bigint; ps: bigint; po: bigint }>
    >(Prisma.sql`
      SELECT to_char((s."startedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone})::date, 'YYYY-MM-DD') AS day,
        t.channel, t.provider, t.paid,
        COUNT(*) AS sessions,
        COUNT(*) FILTER (WHERE s."productViewCount" > 0) AS pv,
        COUNT(*) FILTER (WHERE s."addToCartCount" > 0) AS atc,
        COUNT(*) FILTER (WHERE s."cartViewCount" > 0) AS cv,
        COUNT(*) FILTER (WHERE s."checkoutStartedAt" IS NOT NULL) AS cs,
        COUNT(*) FILTER (WHERE s."checkoutCompletedAt" IS NOT NULL) AS cc,
        COUNT(*) FILTER (WHERE o."id" IS NOT NULL) AS ps,
        COUNT(DISTINCT o."id") AS po
      FROM "StorefrontSession" s
      LEFT JOIN LATERAL (
        SELECT "acquisitionChannel" AS channel, "acquisitionProvider" AS provider, "acquisitionPaid" AS paid
        FROM "StorefrontSessionTouch" WHERE "sessionId" = s."id" ORDER BY "ordinal" ASC LIMIT 1
      ) t ON TRUE
      LEFT JOIN "Order" o ON o."id" = s."orderId" AND s."orderLinkStatus" = 'LINKED' AND o."isTest" = FALSE AND o."cancelledAt" IS NULL
      WHERE s."storeId" = ${storeId}::uuid AND s."startedAt" BETWEEN ${from} AND ${to}
      GROUP BY 1, 2, 3, 4`);
    return rows.map((r) => ({
      day: r.day, channel: r.channel, provider: r.provider, paid: r.paid,
      sessions: num(r.sessions), productViewSessions: num(r.pv), addToCartSessions: num(r.atc), cartViewSessions: num(r.cv),
      checkoutStartedSessions: num(r.cs), checkoutCompletedSessions: num(r.cc), purchaseSessions: num(r.ps), purchaseOrders: num(r.po),
    }));
  }

  /** The same stage counts per device class of the session. A null class is a session from before device capture began. */
  async deviceFunnelRows(storeId: string, from: Date, to: Date): Promise<DeviceFunnelRow[]> {
    const rows = await prisma.$queryRaw<Array<{ device: string | null; sessions: bigint; pv: bigint; atc: bigint; cv: bigint; cs: bigint; cc: bigint; ps: bigint }>>(Prisma.sql`
      SELECT s."deviceClass" AS device,
        COUNT(*) AS sessions,
        COUNT(*) FILTER (WHERE s."productViewCount" > 0) AS pv,
        COUNT(*) FILTER (WHERE s."addToCartCount" > 0) AS atc,
        COUNT(*) FILTER (WHERE s."cartViewCount" > 0) AS cv,
        COUNT(*) FILTER (WHERE s."checkoutStartedAt" IS NOT NULL) AS cs,
        COUNT(*) FILTER (WHERE s."checkoutCompletedAt" IS NOT NULL) AS cc,
        COUNT(*) FILTER (WHERE o."id" IS NOT NULL) AS ps
      FROM "StorefrontSession" s
      LEFT JOIN "Order" o ON o."id" = s."orderId" AND s."orderLinkStatus" = 'LINKED' AND o."isTest" = FALSE AND o."cancelledAt" IS NULL
      WHERE s."storeId" = ${storeId}::uuid AND s."startedAt" BETWEEN ${from} AND ${to}
      GROUP BY 1`);
    return rows.map((r) => ({
      device: r.device, sessions: num(r.sessions), productViewSessions: num(r.pv), addToCartSessions: num(r.atc), cartViewSessions: num(r.cv),
      checkoutStartedSessions: num(r.cs), checkoutCompletedSessions: num(r.cc), purchaseSessions: num(r.ps),
    }));
  }

  /** How visitors behave on the site: one-page share, time and pages per visit, over sessions that started in the window. */
  async visitStats(storeId: string, from: Date, to: Date) {
    const [row] = await prisma.$queryRaw<Array<{ sessions: bigint; one_page: bigint; avg_seconds: number | null; avg_pages: number | null }>>(Prisma.sql`
      SELECT COUNT(*) AS sessions,
        COUNT(*) FILTER (WHERE s."pageViewCount" <= 1) AS one_page,
        AVG(EXTRACT(EPOCH FROM (s."endedAt" - s."startedAt")))::float8 AS avg_seconds,
        AVG(s."pageViewCount")::float8 AS avg_pages
      FROM "StorefrontSession" s
      WHERE s."storeId" = ${storeId}::uuid AND s."startedAt" BETWEEN ${from} AND ${to}`);
    return { sessions: num(row?.sessions), onePage: num(row?.one_page), avgSeconds: row?.avg_seconds ?? null, avgPages: row?.avg_pages ?? null };
  }

  /**
   * Visits by the first `utm_campaign` each one arrived with (AHM-320), largest first, and how many visits carried one at all.
   * The tag is the merchant's own text. One that holds an @ may be somebody's address, so it is never returned.
   */
  async utmCampaigns(storeId: string, from: Date, to: Date, limit: number) {
    const rows = await prisma.$queryRaw<Array<{ campaign: string; source: string | null; medium: string | null; sessions: bigint; atc: bigint; cs: bigint; ps: bigint; tagged: bigint; campaigns: bigint }>>(Prisma.sql`
      SELECT t.campaign, t.source, t.medium,
        COUNT(*) AS sessions,
        COUNT(*) FILTER (WHERE s."addToCartCount" > 0) AS atc,
        COUNT(*) FILTER (WHERE s."checkoutStartedAt" IS NOT NULL) AS cs,
        COUNT(*) FILTER (WHERE o."id" IS NOT NULL) AS ps,
        SUM(COUNT(*)) OVER () AS tagged,
        COUNT(*) OVER () AS campaigns
      FROM "StorefrontSession" s
      JOIN LATERAL (
        SELECT LEFT(BTRIM("utmCampaign"), 120) AS campaign, NULLIF(LEFT(LOWER(BTRIM("utmSource")), 60), '') AS source, NULLIF(LEFT(LOWER(BTRIM("utmMedium")), 60), '') AS medium
        FROM "StorefrontSessionTouch" WHERE "sessionId" = s."id" AND BTRIM(COALESCE("utmCampaign", '')) <> '' ORDER BY "ordinal" ASC LIMIT 1
      ) t ON TRUE
      LEFT JOIN "Order" o ON o."id" = s."orderId" AND s."orderLinkStatus" = 'LINKED' AND o."isTest" = FALSE AND o."cancelledAt" IS NULL
      WHERE s."storeId" = ${storeId}::uuid AND s."startedAt" BETWEEN ${from} AND ${to}
        AND CONCAT(t.campaign, t.source, t.medium) NOT LIKE '%@%'
      GROUP BY 1, 2, 3
      ORDER BY COUNT(*) DESC, 1, 2, 3
      LIMIT ${limit}`);
    return {
      taggedSessions: num(rows[0]?.tagged),
      campaigns: num(rows[0]?.campaigns),
      items: rows.map((r) => ({ campaign: r.campaign, source: r.source, medium: r.medium, sessions: num(r.sessions), addToCartSessions: num(r.atc), checkoutStartedSessions: num(r.cs), purchaseSessions: num(r.ps) })),
    };
  }

  /**
   * Sessions grouped by the ad campaign of their first touch that carries a campaign id (AHM-260), with each stage counted once
   * per session. `paidSessions` is every session whose first touch was a paid click, `campaignSessions` how many of those
   * carry a campaign id, so the caller can tell how much of the paid traffic the join covers.
   */
  async campaignFunnel(storeId: string, from: Date, to: Date): Promise<CampaignFunnelRead> {
    const [rows, [totals]] = await Promise.all([
      prisma.$queryRaw<Array<{ provider: string; campaign: string; sessions: bigint; pv: bigint; atc: bigint; cs: bigint; cc: bigint }>>(Prisma.sql`
        SELECT t.provider, t.campaign,
          COUNT(*) AS sessions,
          COUNT(*) FILTER (WHERE s."productViewCount" > 0) AS pv,
          COUNT(*) FILTER (WHERE s."addToCartCount" > 0) AS atc,
          COUNT(*) FILTER (WHERE s."checkoutStartedAt" IS NOT NULL) AS cs,
          COUNT(*) FILTER (WHERE s."checkoutCompletedAt" IS NOT NULL) AS cc
        FROM "StorefrontSession" s
        JOIN LATERAL (
          SELECT CASE WHEN "metaCampaignExternalId" IS NOT NULL THEN 'META' ELSE 'TIKTOK' END AS provider,
                 COALESCE("metaCampaignExternalId", "tiktokCampaignExternalId") AS campaign
          FROM "StorefrontSessionTouch"
          WHERE "sessionId" = s."id" AND ("metaCampaignExternalId" IS NOT NULL OR "tiktokCampaignExternalId" IS NOT NULL)
          ORDER BY "ordinal" ASC LIMIT 1
        ) t ON TRUE
        WHERE s."storeId" = ${storeId}::uuid AND s."startedAt" BETWEEN ${from} AND ${to}
        GROUP BY 1, 2`),
      prisma.$queryRaw<Array<{ paid: bigint; linked: bigint }>>(Prisma.sql`
        SELECT COUNT(*) AS paid, COUNT(*) FILTER (WHERE x.linked) AS linked
        FROM (
          SELECT EXISTS (SELECT 1 FROM "StorefrontSessionTouch" c WHERE c."sessionId" = s."id" AND (c."metaCampaignExternalId" IS NOT NULL OR c."tiktokCampaignExternalId" IS NOT NULL)) AS linked,
                 COALESCE((SELECT "acquisitionPaid" FROM "StorefrontSessionTouch" f WHERE f."sessionId" = s."id" ORDER BY f."ordinal" ASC LIMIT 1), FALSE) AS first_paid
          FROM "StorefrontSession" s
          WHERE s."storeId" = ${storeId}::uuid AND s."startedAt" BETWEEN ${from} AND ${to}
        ) x
        WHERE x.first_paid OR x.linked`),
    ]);
    return {
      rows: rows.map((r) => ({
        provider: r.provider === 'META' ? ('META' as const) : ('TIKTOK' as const),
        campaignExternalId: r.campaign,
        sessions: num(r.sessions), productViewSessions: num(r.pv), addToCartSessions: num(r.atc), checkoutStartedSessions: num(r.cs), checkoutCompletedSessions: num(r.cc),
      })),
      paidSessions: num(totals?.paid),
      campaignSessions: num(totals?.linked),
    };
  }

  /** Genuine Shopify orders created in the window, and how many of them have a linked pixel session. */
  async orderLinkage(storeId: string, from: Date, to: Date) {
    const [row] = await prisma.$queryRaw<Array<{ total: bigint; linked: bigint }>>(Prisma.sql`
      SELECT COUNT(*) AS total,
        COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM "StorefrontSession" s WHERE s."orderId" = o."id" AND s."orderLinkStatus" = 'LINKED')) AS linked
      FROM "Order" o
      WHERE o."storeId" = ${storeId}::uuid AND o."shopifyCreatedAt" BETWEEN ${from} AND ${to} AND o."isTest" = FALSE AND o."cancelledAt" IS NULL`);
    return { shopifyOrders: num(row?.total), ordersWithSession: num(row?.linked) };
  }

  /** The filter as SQL. Sessions have no relation to orders, so "purchased" is an EXISTS against genuine (not test, not cancelled) orders. */
  private filterSql(storeId: string, filter: SessionListFilter): Prisma.Sql {
    const parts: Prisma.Sql[] = [Prisma.sql`s."storeId" = ${storeId}::uuid AND s."startedAt" BETWEEN ${filter.from} AND ${filter.to}`];
    if (filter.channel || filter.provider) {
      parts.push(Prisma.sql`EXISTS (SELECT 1 FROM "StorefrontSessionTouch" t WHERE t."sessionId" = s."id" AND t."ordinal" = 1
        ${filter.channel ? Prisma.sql`AND t."acquisitionChannel" = ${filter.channel}` : Prisma.empty}
        ${filter.provider ? Prisma.sql`AND t."acquisitionProvider" = ${filter.provider}` : Prisma.empty})`);
    }
    if (filter.checkoutCompleted !== undefined) parts.push(filter.checkoutCompleted ? Prisma.sql`s."checkoutCompletedAt" IS NOT NULL` : Prisma.sql`s."checkoutCompletedAt" IS NULL`);
    if (filter.purchased !== undefined) {
      const genuine = Prisma.sql`EXISTS (SELECT 1 FROM "Order" o WHERE o."id" = s."orderId" AND s."orderLinkStatus" = 'LINKED' AND o."isTest" = FALSE AND o."cancelledAt" IS NULL)`;
      parts.push(filter.purchased ? genuine : Prisma.sql`NOT ${genuine}`);
    }
    return Prisma.join(parts, ' AND ');
  }

  async listSessions(storeId: string, filter: SessionListFilter): Promise<{ items: RawSession[]; total: number }> {
    const where = this.filterSql(storeId, filter);
    const [idRows, countRows] = await Promise.all([
      prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT s."id" FROM "StorefrontSession" s WHERE ${where} ORDER BY s."startedAt" DESC, s."id" DESC OFFSET ${(filter.page - 1) * filter.limit} LIMIT ${filter.limit}`),
      prisma.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`SELECT COUNT(*) AS total FROM "StorefrontSession" s WHERE ${where}`),
    ]);
    const ids = idRows.map((r) => r.id);
    const rows = ids.length === 0 ? [] : await prisma.storefrontSession.findMany({ where: { storeId, id: { in: ids } }, select: SESSION_SELECT });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return { items: ids.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => Boolean(r)), total: num(countRows[0]?.total) };
  }

  getSession(storeId: string, sessionId: string): Promise<(RawSession & { browserSessionId: string }) | null> {
    return prisma.storefrontSession.findFirst({ where: { id: sessionId, storeId }, select: { ...SESSION_SELECT, browserSessionId: true } });
  }

  getTimeline(storeId: string, browserSessionId: string): Promise<RawTimelineEvent[]> {
    return prisma.storefrontEvent.findMany({
      where: { storeId, sessionId: browserSessionId },
      orderBy: [{ eventAt: 'asc' }, { receivedAt: 'asc' }, { eventId: 'asc' }],
      take: 500,
      select: { eventName: true, eventAt: true, pageUrl: true, productExternalId: true, collectionExternalId: true, quantity: true },
    });
  }

  /** Orders by first-party attribution state and source, from the current evidence version of each order. */
  async attributionRows(storeId: string, from: Date, to: Date, currency: string): Promise<AttributionRow[]> {
    const rows = await prisma.$queryRaw<Array<{ channel: string | null; provider: string | null; paid: boolean | null; state: AttributionRow['state']; orders: bigint; revenue: Prisma.Decimal | null }>>(Prisma.sql`
      SELECT e."channel", e."provider", e."paid", e."state", COUNT(*) AS orders, COALESCE(SUM(o."currentTotalAmount"), 0) AS revenue
      FROM "OrderAttributionEvidence" e JOIN "Order" o ON o."id" = e."orderId"
      WHERE e."storeId" = ${storeId}::uuid AND e."supersededAt" IS NULL
        AND o."shopifyCreatedAt" BETWEEN ${from} AND ${to} AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."currencyCode" = ${currency}
      GROUP BY 1, 2, 3, 4`);
    return rows.map((r) => ({ channel: r.channel, provider: r.provider, paid: r.paid, state: r.state, orders: num(r.orders), revenue: num(r.revenue) }));
  }

  async attributionCoverage(storeId: string, from: Date, to: Date, currency: string) {
    const [row] = await prisma.$queryRaw<Array<{ total: bigint; with_evidence: bigint }>>(Prisma.sql`
      SELECT COUNT(*) AS total,
        COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM "OrderAttributionEvidence" e WHERE e."orderId" = o."id" AND e."supersededAt" IS NULL)) AS with_evidence
      FROM "Order" o
      WHERE o."storeId" = ${storeId}::uuid AND o."shopifyCreatedAt" BETWEEN ${from} AND ${to} AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."currencyCode" = ${currency}`);
    return { orders: num(row?.total), ordersWithEvidence: num(row?.with_evidence) };
  }

  /** The most common touch paths (channel sequences) of orders that have touches. Only channel names leave the database. */
  async attributionPaths(storeId: string, from: Date, to: Date, currency: string, limit: number) {
    const rows = await prisma.$queryRaw<Array<{ path: string; orders: bigint; revenue: Prisma.Decimal | null }>>(Prisma.sql`
      SELECT path, COUNT(*) AS orders, COALESCE(SUM(total), 0) AS revenue FROM (
        SELECT o."currentTotalAmount" AS total,
          (SELECT string_agg(
              CASE WHEN (x.t->>'paid')::boolean IS TRUE THEN COALESCE(x.t->>'provider', x.t->>'channel', 'UNKNOWN') || ' ads'
                   ELSE COALESCE(x.t->>'channel', 'UNKNOWN') END,
              ' > ' ORDER BY x.ord)
           FROM jsonb_array_elements(e."touches") WITH ORDINALITY AS x(t, ord)) AS path
        FROM "OrderAttributionEvidence" e JOIN "Order" o ON o."id" = e."orderId"
        WHERE e."storeId" = ${storeId}::uuid AND e."supersededAt" IS NULL AND e."touchCount" > 0
          AND o."shopifyCreatedAt" BETWEEN ${from} AND ${to} AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."currencyCode" = ${currency}
      ) p WHERE path IS NOT NULL GROUP BY path ORDER BY COUNT(*) DESC, path ASC LIMIT ${limit}`);
    return rows.map((r) => ({ path: r.path, orders: num(r.orders), revenue: num(r.revenue) }));
  }
}
