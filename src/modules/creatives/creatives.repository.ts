import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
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
