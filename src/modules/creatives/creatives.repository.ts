import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import type { AdDayRow } from './creative-analysis.js';
import type { AdWindowMetrics } from './top-creatives.js';

type Raw = {
  ad_id: string;
  bucket: 'CURRENT' | 'PREVIOUS';
  currency: string | null;
  spend: Prisma.Decimal | string | number | null;
  impressions: bigint | number | null;
  clicks: bigint | number | null;
  purchases: Prisma.Decimal | string | number | null;
  purchases_rows: bigint | number | null;
  weighted_frequency: Prisma.Decimal | string | number | null;
  frequency_impressions: Prisma.Decimal | string | number | null;
};
const num = (v: Prisma.Decimal | string | number | bigint | null) => (v === null ? 0 : Number(v));

export interface AdMetricsRow {
  adId: string;
  currency: string | null;
  current: AdWindowMetrics | null;
  previous: AdWindowMetrics | null;
}

/** Read-only. Reads the canonical daily facts, the ad and creative metadata, and the first-party pixel attribution. */
export class CreativesRepository {
  async storeSettings(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
  }

  /** AD-level daily facts grouped by ad and window. `purchases` is null for a window where the platform reported none. */
  async adMetrics(input: { accountIds: string[]; currentFrom: Date; currentTo: Date; previousFrom: Date; previousTo: Date }): Promise<AdMetricsRow[]> {
    if (input.accountIds.length === 0) return [];
    const rows = await prisma.$queryRaw<Raw[]>(Prisma.sql`
      SELECT
        metric."adId" AS ad_id,
        CASE WHEN metric."date" BETWEEN ${input.currentFrom} AND ${input.currentTo} THEN 'CURRENT' ELSE 'PREVIOUS' END AS bucket,
        metric."currency" AS currency,
        COALESCE(SUM(metric."spend"), 0) AS spend,
        COALESCE(SUM(metric."impressions"), 0) AS impressions,
        COALESCE(SUM(metric."clicks"), 0) AS clicks,
        SUM(metric."conversions") AS purchases,
        COUNT(metric."conversions") AS purchases_rows,
        COALESCE(SUM(CASE WHEN metric."frequency" IS NOT NULL AND metric."impressions" > 0 THEN metric."frequency" * metric."impressions" ELSE 0 END), 0) AS weighted_frequency,
        COALESCE(SUM(CASE WHEN metric."frequency" IS NOT NULL AND metric."impressions" > 0 THEN metric."impressions" ELSE 0 END), 0) AS frequency_impressions
      FROM "AdvertisingDailyMetric" metric
      WHERE metric."level" = 'AD'
        AND metric."adId" IS NOT NULL
        AND metric."accountId" IN (${Prisma.join(input.accountIds.map((id) => Prisma.sql`${id}::uuid`))})
        AND metric."date" BETWEEN ${input.previousFrom} AND ${input.currentTo}
      GROUP BY metric."adId", bucket, metric."currency"
    `);
    const byAd = new Map<string, AdMetricsRow>();
    for (const r of rows) {
      const entry = byAd.get(r.ad_id) ?? { adId: r.ad_id, currency: r.currency, current: null, previous: null };
      const frequencyImpressions = num(r.frequency_impressions);
      const metrics: AdWindowMetrics = {
        spend: num(r.spend),
        impressions: num(r.impressions),
        clicks: num(r.clicks),
        purchases: num(r.purchases_rows) > 0 ? num(r.purchases) : null,
        frequency: frequencyImpressions > 0 ? num(r.weighted_frequency) / frequencyImpressions : null,
      };
      if (r.bucket === 'CURRENT') entry.current = metrics;
      else entry.previous = metrics;
      entry.currency ??= r.currency;
      byAd.set(r.ad_id, entry);
    }
    return [...byAd.values()];
  }

  /**
   * Daily AD rows (both windows) for the ads that had enough impressions in the current window, biggest spend first.
   * Only the provider fields the analysis reads are pulled out of the metrics JSON, so a long action list is not shipped
   * for every row.
   */
  async analysisRows(input: { accountIds: string[]; currentFrom: Date; currentTo: Date; previousFrom: Date; limit: number; minImpressions: number; adId?: string }) {
    if (input.accountIds.length === 0) return [] as Array<AdDayRow & { bucket: 'CURRENT' | 'PREVIOUS'; currency: string | null }>;
    const accounts = Prisma.join(input.accountIds.map((id) => Prisma.sql`${id}::uuid`));
    const only = input.adId ? Prisma.sql`AND m."adId" = ${input.adId}::uuid` : Prisma.empty;
    const rows = await prisma.$queryRaw<Array<{
      ad_id: string; day: string; bucket: 'CURRENT' | 'PREVIOUS'; currency: string | null; spend: Prisma.Decimal | null; impressions: bigint | null; clicks: bigint | null;
      frequency: Prisma.Decimal | null; conversions: Prisma.Decimal | null; conversion_value: Prisma.Decimal | null; pm: Record<string, unknown> | null;
    }>>(Prisma.sql`
      WITH picked AS (
        SELECT m."adId" FROM "AdvertisingDailyMetric" m
        WHERE m."level" = 'AD' AND m."adId" IS NOT NULL AND m."accountId" IN (${accounts}) AND m."date" BETWEEN ${input.currentFrom} AND ${input.currentTo} ${only}
        GROUP BY m."adId" HAVING COALESCE(SUM(m."impressions"), 0) >= ${input.minImpressions}
        ORDER BY COALESCE(SUM(m."spend"), 0) DESC, m."adId" ASC LIMIT ${input.limit}
      )
      SELECT m."adId" AS ad_id, to_char(m."date", 'YYYY-MM-DD') AS day,
        CASE WHEN m."date" BETWEEN ${input.currentFrom} AND ${input.currentTo} THEN 'CURRENT' ELSE 'PREVIOUS' END AS bucket,
        m."currency" AS currency, m."spend" AS spend, m."impressions" AS impressions, m."clicks" AS clicks, m."frequency" AS frequency,
        m."conversions" AS conversions, m."conversionValue" AS conversion_value,
        jsonb_build_object(
          'actions', m."providerMetrics"->'actions', 'videoMetrics', m."providerMetrics"->'videoMetrics',
          'outboundClicks', m."providerMetrics"->'outboundClicks', 'inlineLinkClicks', m."providerMetrics"->'inlineLinkClicks',
          'videoPlayActions', m."providerMetrics"->'videoPlayActions', 'videoWatched2s', m."providerMetrics"->'videoWatched2s',
          'videoWatched6s', m."providerMetrics"->'videoWatched6s', 'videoViewsP25', m."providerMetrics"->'videoViewsP25',
          'videoViewsP50', m."providerMetrics"->'videoViewsP50', 'videoViewsP75', m."providerMetrics"->'videoViewsP75',
          'videoViewsP100', m."providerMetrics"->'videoViewsP100') AS pm
      FROM "AdvertisingDailyMetric" m
      WHERE m."level" = 'AD' AND m."adId" IN (SELECT "adId" FROM picked) AND m."accountId" IN (${accounts})
        AND m."date" BETWEEN ${input.previousFrom} AND ${input.currentTo}
      ORDER BY m."adId", m."date"`);
    return rows.map((r) => ({
      adId: r.ad_id, date: r.day, bucket: r.bucket, currency: r.currency,
      spend: num(r.spend), impressions: num(r.impressions), clicks: num(r.clicks),
      frequency: r.frequency === null ? null : num(r.frequency),
      conversions: r.conversions === null ? null : num(r.conversions),
      conversionValue: r.conversion_value === null ? null : num(r.conversion_value),
      providerMetrics: r.pm,
    }));
  }

  /**
   * Daily AD rows for the creatives that spent the most in the window, with the campaign objective, for the per-creative read
   * (AHM-259). Only the provider fields the read uses are pulled out of the metrics JSON.
   */
  async creativeDayRows(input: { accountIds: string[]; from: Date; to: Date; limit: number }) {
    if (input.accountIds.length === 0) return [];
    const accounts = Prisma.join(input.accountIds.map((id) => Prisma.sql`${id}::uuid`));
    const rows = await prisma.$queryRaw<Array<{
      ad_id: string; creative_id: string; campaign_id: string; objective: string | null; provider: string; day: string; currency: string | null;
      spend: Prisma.Decimal | null; impressions: bigint | null; clicks: bigint | null; frequency: Prisma.Decimal | null;
      conversions: Prisma.Decimal | null; conversion_value: Prisma.Decimal | null; pm: Record<string, unknown> | null;
    }>>(Prisma.sql`
      WITH picked AS (
        SELECT a."creativeId" AS creative_id
        FROM "AdvertisingDailyMetric" m
        JOIN "AdvertisingAd" a ON a."id" = m."adId"
        WHERE m."level" = 'AD' AND a."creativeId" IS NOT NULL AND a."deletedAt" IS NULL
          AND m."accountId" IN (${accounts}) AND m."date" BETWEEN ${input.from} AND ${input.to}
        GROUP BY a."creativeId" HAVING COALESCE(SUM(m."spend"), 0) > 0
        ORDER BY COALESCE(SUM(m."spend"), 0) DESC, a."creativeId" ASC LIMIT ${input.limit}
      )
      SELECT m."adId" AS ad_id, a."creativeId" AS creative_id, a."campaignId" AS campaign_id, camp."objective" AS objective,
        acc."provider"::text AS provider, to_char(m."date", 'YYYY-MM-DD') AS day, m."currency" AS currency,
        m."spend" AS spend, m."impressions" AS impressions, m."clicks" AS clicks, m."frequency" AS frequency,
        m."conversions" AS conversions, m."conversionValue" AS conversion_value,
        jsonb_build_object(
          'actions', m."providerMetrics"->'actions', 'videoMetrics', m."providerMetrics"->'videoMetrics',
          'outboundClicks', m."providerMetrics"->'outboundClicks', 'inlineLinkClicks', m."providerMetrics"->'inlineLinkClicks',
          'videoPlayActions', m."providerMetrics"->'videoPlayActions', 'videoWatched2s', m."providerMetrics"->'videoWatched2s',
          'videoWatched6s', m."providerMetrics"->'videoWatched6s', 'videoViewsP25', m."providerMetrics"->'videoViewsP25',
          'videoViewsP50', m."providerMetrics"->'videoViewsP50', 'videoViewsP75', m."providerMetrics"->'videoViewsP75',
          'videoViewsP100', m."providerMetrics"->'videoViewsP100') AS pm
      FROM "AdvertisingDailyMetric" m
      JOIN "AdvertisingAd" a ON a."id" = m."adId"
      JOIN "AdvertisingCampaign" camp ON camp."id" = a."campaignId"
      JOIN "AdvertisingAccount" acc ON acc."id" = m."accountId"
      WHERE m."level" = 'AD' AND a."creativeId" IN (SELECT creative_id FROM picked) AND m."accountId" IN (${accounts})
        AND m."date" BETWEEN ${input.from} AND ${input.to}
      ORDER BY a."creativeId", m."adId", m."date"`);
    return rows.map((r) => ({
      adId: r.ad_id, creativeId: r.creative_id, campaignId: r.campaign_id, objective: r.objective, provider: r.provider, date: r.day, currency: r.currency,
      spend: num(r.spend), impressions: num(r.impressions), clicks: num(r.clicks),
      frequency: r.frequency === null ? null : num(r.frequency),
      conversions: r.conversions === null ? null : num(r.conversions),
      conversionValue: r.conversion_value === null ? null : num(r.conversion_value),
      providerMetrics: r.pm,
    }));
  }

  /** What each creative is, and the length of its video when the platform gave one. */
  async creativeDetails(creativeIds: string[]) {
    if (creativeIds.length === 0) return new Map<string, { name: string | null; title: string | null; thumbnailUrl: string | null; imageUrl: string | null; hasVideo: boolean; videoLengthSeconds: number | null; createdAt: Date | null }>();
    const rows = await prisma.advertisingCreative.findMany({
      where: { id: { in: creativeIds } },
      select: { id: true, name: true, title: true, thumbnailUrl: true, imageUrl: true, videoId: true, providerData: true, providerCreatedAt: true },
    });
    return new Map(
      rows.map((c) => {
        const data = c.providerData && typeof c.providerData === 'object' && !Array.isArray(c.providerData) ? (c.providerData as Record<string, unknown>) : {};
        const length = typeof data.videoLengthSeconds === 'number' && Number.isFinite(data.videoLengthSeconds) && data.videoLengthSeconds > 0 ? data.videoLengthSeconds : null;
        return [c.id, { name: c.name, title: c.title, thumbnailUrl: c.thumbnailUrl, imageUrl: c.imageUrl, hasVideo: Boolean(c.videoId), videoLengthSeconds: length, createdAt: c.providerCreatedAt }] as const;
      }),
    );
  }

  /** Ad id → the platform's own id, to join the first-party attribution that is keyed by the platform id. */
  async adExternalIds(adIds: string[]) {
    if (adIds.length === 0) return new Map<string, string>();
    const ads = await prisma.advertisingAd.findMany({ where: { id: { in: adIds } }, select: { id: true, providerEntityId: true } });
    return new Map(ads.map((a) => [a.id, a.providerEntityId]));
  }

  async adDetails(adIds: string[]) {
    if (adIds.length === 0) return new Map<string, Awaited<ReturnType<CreativesRepository['loadAds']>>[number]>();
    const ads = await this.loadAds(adIds);
    return new Map(ads.map((ad) => [ad.id, ad]));
  }

  private loadAds(adIds: string[]) {
    return prisma.advertisingAd.findMany({
      where: { id: { in: adIds }, deletedAt: null },
      select: {
        id: true,
        providerEntityId: true,
        name: true,
        status: true,
        effectiveStatus: true,
        format: true,
        account: { select: { provider: true } },
        campaign: { select: { id: true, name: true } },
        creative: { select: { name: true, title: true, body: true, callToActionType: true, imageUrl: true, thumbnailUrl: true, videoId: true } },
      },
    });
  }

  /** Last-touch purchase sessions per Meta ad external id from the first-party pixel. An ad with no row has no first-party attribution. */
  async firstPartyPurchases(storeId: string, from: Date, to: Date): Promise<Map<string, number>> {
    const rows = await prisma.storefrontAttributionDaily.groupBy({
      by: ['metaAdExternalId'],
      where: { storeId, dimension: 'META_AD', bucketDate: { gte: from, lte: to }, metaAdExternalId: { not: null } },
      _sum: { lastTouchPurchaseSessionCount: true },
    });
    return new Map(rows.filter((r) => r.metaAdExternalId).map((r) => [r.metaAdExternalId!, r._sum.lastTouchPurchaseSessionCount ?? 0]));
  }
}
