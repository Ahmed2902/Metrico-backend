import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { addDateDays, storeDate, startOfReportingWeek } from '../../lib/store-dates.js';
import { unifiedAdvertisingScopeService, type UnifiedAdvertisingScopeService } from '../advertising/index.js';
import { CREATIVE_FATIGUE_THRESHOLDS } from '../intelligence/index.js';
import { CreativesRepository } from './creatives.repository.js';
import { BASIS_LABELS, MIN_RANKED_IMPRESSIONS, rankTopCreatives, type CreativeAdInput, type CreativeProvider } from './top-creatives.js';

export const CREATIVES_CONTRACT_VERSION = 1;

export const topCreativesQuerySchema = z.object({
  /** 0 is the most recent completed Sunday-to-Saturday week. */
  weeksAgo: z.coerce.number().int().min(0).max(12).default(0),
  provider: z.enum(['META', 'TIKTOK', 'GOOGLE_ADS']).optional(),
  limit: z.coerce.number().int().min(1).max(25).default(10),
});
export type TopCreativesQuery = z.infer<typeof topCreativesQuerySchema>;

const EMPTY = { spend: 0, impressions: 0, clicks: 0, purchases: null, frequency: null } as const;

/**
 * Top creatives of the store-local week (AHM-190). Ranks ads across Meta, TikTok and Google Ads by Shopify-backed
 * results where first-party attribution exists, otherwise by platform-reported purchases, and labels the basis on every
 * item. Reads only: there is no provider write call here.
 */
export class CreativesService {
  constructor(
    private readonly repository = new CreativesRepository(),
    private readonly scope: Pick<UnifiedAdvertisingScopeService, 'resolve'> = unifiedAdvertisingScopeService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async topCreatives(storeId: string, query: TopCreativesQuery) {
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    // The last completed Sunday-to-Saturday week, then the one before it.
    const currentFrom = addDateDays(startOfReportingWeek(today), -7 * (query.weeksAgo + 1));
    const currentTo = addDateDays(currentFrom, 6);
    const previousFrom = addDateDays(currentFrom, -7);
    const previousTo = addDateDays(currentFrom, -1);
    const range = { from: currentFrom, to: currentTo, timezone: store.ianaTimezone };
    const comparison = { from: previousFrom, to: previousTo };

    const base = {
      contractVersion: CREATIVES_CONTRACT_VERSION,
      range,
      comparison,
      basis: {
        ranking: 'Ads are ranked by Shopify purchases where this ad was the last touch (Metrico Pixel) when Metrico has first-party attribution for the ad, otherwise by purchases the ad platform reports. Every item says which.',
        labels: BASIS_LABELS,
        fatigue: 'Symptoms only, versus the week before: frequency up, click-through down and cost per purchase up. Unknown where the platform reports no frequency or the ad had too little spend or too few impressions.',
        minimumImpressionsToRank: MIN_RANKED_IMPRESSIONS,
        fatigueThresholds: CREATIVE_FATIGUE_THRESHOLDS,
      },
    };

    let accounts;
    try {
      const resolved = (await this.scope.resolve({ storeId, provider: query.provider ?? 'ALL' })).accounts;
      accounts = query.provider ? resolved.filter((a) => a.provider === query.provider) : resolved;
    } catch (error) {
      // A plan that needs the merchant to pick an ad channel first: say so, rather than showing nothing as if it were empty.
      if (error instanceof AppError) return { ...base, state: 'BLOCKED' as const, blocked: error.code ?? 'ADVERTISING_BLOCKED', items: [], ranked: 0, mixedBasis: false, excluded: { withoutResult: 0, belowImpressions: 0 } };
      throw error;
    }
    if (accounts.length === 0) return { ...base, state: 'NO_AD_ACCOUNT' as const, blocked: null, items: [], ranked: 0, mixedBasis: false, excluded: { withoutResult: 0, belowImpressions: 0 } };

    const day = (date: string) => new Date(`${date}T00:00:00.000Z`);
    const [metrics, firstParty] = await Promise.all([
      this.repository.adMetrics({ accountIds: accounts.map((a) => a.id), currentFrom: day(currentFrom), currentTo: day(currentTo), previousFrom: day(previousFrom), previousTo: day(previousTo) }),
      this.repository.firstPartyPurchases(storeId, day(currentFrom), day(currentTo)),
    ]);
    const details = await this.repository.adDetails(metrics.map((m) => m.adId));

    const ads: CreativeAdInput[] = [];
    for (const m of metrics) {
      const ad = details.get(m.adId);
      if (!ad) continue;
      const provider = ad.account.provider as CreativeProvider;
      ads.push({
        adId: ad.id,
        provider,
        name: ad.name,
        status: ad.effectiveStatus ?? ad.status,
        format: ad.format,
        currency: m.currency,
        campaign: ad.campaign ? { id: ad.campaign.id, name: ad.campaign.name } : null,
        creative: ad.creative ? { name: ad.creative.name, title: ad.creative.title, body: ad.creative.body, callToAction: ad.creative.callToActionType, imageUrl: ad.creative.imageUrl, thumbnailUrl: ad.creative.thumbnailUrl, hasVideo: Boolean(ad.creative.videoId) } : null,
        current: m.current ?? { ...EMPTY },
        previous: m.previous ?? { ...EMPTY },
        // Only Meta ads have exact first-party attribution to an ad.
        firstPartyPurchases: provider === 'META' && firstParty.has(ad.providerEntityId) ? firstParty.get(ad.providerEntityId)! : null,
      });
    }
    const ranking = rankTopCreatives(ads, { limit: query.limit });
    return { ...base, state: ranking.items.length > 0 ? ('OK' as const) : ('NO_RESULTS' as const), blocked: null, ...ranking };
  }
}
export const creativesService = new CreativesService();
