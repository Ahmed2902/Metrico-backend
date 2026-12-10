import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { addDateDays, storeDate, startOfReportingWeek } from '../../lib/store-dates.js';
import { unifiedAdvertisingScopeService, type UnifiedAdvertisingScopeService } from '../advertising/index.js';
import { CREATIVE_FATIGUE_THRESHOLDS } from '../intelligence/index.js';
import { CreativesRepository } from './creatives.repository.js';
import { ANALYSIS_THRESHOLDS, MIN_IMPRESSIONS_FOR_RATES, VIDEO_DEFINITIONS, aggregateAdFacts, analyseCreatives, type AnalysisAdInput, type AnalysisProvider } from './creative-analysis.js';
import { CHECKPOINT_LIMIT } from './creative-read-model.js';
import { loadCreativeReads } from './creative-reads.js';
import { CREATIVE_RULES_CONFIG } from './creative-rules.js';
import { BASIS_LABELS, MIN_RANKED_IMPRESSIONS, rankTopCreatives, type CreativeAdInput, type CreativeProvider } from './top-creatives.js';

export const CREATIVES_CONTRACT_VERSION = 1;

export const topCreativesQuerySchema = z.object({
  /** 0 is the most recent completed Sunday-to-Saturday week. */
  weeksAgo: z.coerce.number().int().min(0).max(12).default(0),
  provider: z.enum(['META', 'TIKTOK', 'GOOGLE_ADS']).optional(),
  limit: z.coerce.number().int().min(1).max(25).default(10),
});
export type TopCreativesQuery = z.infer<typeof topCreativesQuerySchema>;

const rangeDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const creativeAnalysisQuerySchema = z
  .object({
    days: z.coerce.number().int().min(1).max(90).default(14),
    from: rangeDate.optional(),
    to: rangeDate.optional(),
    provider: z.enum(['META', 'TIKTOK', 'GOOGLE_ADS']).optional(),
    mediaType: z.enum(['VIDEO', 'IMAGE']).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine((v) => Boolean(v.from) === Boolean(v.to), { message: 'from and to must be provided together' });
export type CreativeAnalysisQuery = z.input<typeof creativeAnalysisQuerySchema>;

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

  /**
   * Hook, hold, retention, funnel and a plain-language diagnosis for each creative (AHM-242). The diagnosis compares each ad
   * with the account's own median for the same platform and media type. Reads only.
   */
  async analysis(storeId: string, rawQuery: CreativeAnalysisQuery, adId?: string) {
    const query = creativeAnalysisQuerySchema.parse(rawQuery);
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    const to = query.to ?? today;
    const from = query.from ?? addDateDays(to, -(query.days - 1));
    if (from > to) throw new AppError('from must be on or before to', 400, 'CREATIVES_BAD_RANGE');
    const length = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
    if (length > 90) throw new AppError('The range can be at most 90 days', 400, 'CREATIVES_BAD_RANGE');
    const previousTo = addDateDays(from, -1);
    const previousFrom = addDateDays(previousTo, -(length - 1));
    const base = {
      contractVersion: CREATIVES_CONTRACT_VERSION,
      range: { from, to, days: length, timezone: store.ianaTimezone },
      comparison: { from: previousFrom, to: previousTo },
      method: {
        summary: 'Each creative is compared with the account’s own median for the same platform and media type, never with an outside benchmark. A diagnosis needs enough impressions and at least three comparable ads, and stays quiet otherwise. Everything here is what the ad platform reports; it is observed behaviour, not a cause.',
        thresholds: ANALYSIS_THRESHOLDS,
        definitions: VIDEO_DEFINITIONS,
        minimumImpressionsForRates: MIN_IMPRESSIONS_FOR_RATES,
      },
    };

    let accounts;
    try {
      const resolved = (await this.scope.resolve({ storeId, provider: query.provider ?? 'ALL' })).accounts;
      accounts = query.provider ? resolved.filter((a) => a.provider === query.provider) : resolved;
    } catch (error) {
      if (error instanceof AppError) return { ...base, state: 'BLOCKED' as const, blocked: error.code ?? 'ADVERTISING_BLOCKED', items: [], benchmarks: [], excluded: { belowImpressions: 0 } };
      throw error;
    }
    if (accounts.length === 0) return { ...base, state: 'NO_AD_ACCOUNT' as const, blocked: null, items: [], benchmarks: [], excluded: { belowImpressions: 0 } };

    const day = (date: string) => new Date(`${date}T00:00:00.000Z`);
    const rows = await this.repository.analysisRows({
      accountIds: accounts.map((a) => a.id), currentFrom: day(from), currentTo: day(to), previousFrom: day(previousFrom),
      // The peers need the whole account, so the page is cut after the comparison is made.
      limit: 300, minImpressions: MIN_IMPRESSIONS_FOR_RATES, adId,
    });
    const details = await this.repository.adDetails([...new Set(rows.map((r) => r.adId))]);
    const byAd = new Map<string, { current: typeof rows; previous: typeof rows; currency: string | null }>();
    for (const r of rows) {
      const entry = byAd.get(r.adId) ?? { current: [], previous: [], currency: r.currency };
      (r.bucket === 'CURRENT' ? entry.current : entry.previous).push(r);
      entry.currency ??= r.currency;
      byAd.set(r.adId, entry);
    }
    const ads: AnalysisAdInput[] = [];
    for (const [id, entry] of byAd) {
      const ad = details.get(id);
      if (!ad) continue;
      const provider = ad.account.provider as AnalysisProvider;
      ads.push({
        adId: ad.id, provider, name: ad.name, status: ad.effectiveStatus ?? ad.status, format: ad.format, currency: entry.currency,
        campaign: ad.campaign ? { id: ad.campaign.id, name: ad.campaign.name } : null,
        creative: ad.creative ? { title: ad.creative.title, body: ad.creative.body, callToAction: ad.creative.callToActionType, imageUrl: ad.creative.imageUrl, thumbnailUrl: ad.creative.thumbnailUrl, hasVideo: Boolean(ad.creative.videoId) } : null,
        current: aggregateAdFacts(provider, entry.current),
        previous: aggregateAdFacts(provider, entry.previous),
      });
    }
    const analysed = analyseCreatives(ads);
    const wanted = analysed.items.filter((i) => (query.mediaType ? i.mediaType === query.mediaType : true));
    const items = adId ? wanted.filter((i) => i.adId === adId) : wanted.slice(0, query.limit);
    return {
      ...base,
      state: items.length > 0 ? ('OK' as const) : ('NO_RESULTS' as const),
      blocked: null,
      items,
      total: wanted.length,
      benchmarks: analysed.benchmarks,
      excluded: { belowImpressions: 'Ads with fewer than the minimum impressions in the period are left out.' },
    };
  }

  /**
   * One read per creative (AHM-259): hook, hold, the retention curve (in seconds when the video length is known), the weekly
   * series behind the fatigue rule, spend share, age and the evidence limits. Platform numbers only. Reads only.
   */
  async creativeReads(storeId: string, query: { limit?: number } = {}) {
    const loaded = await loadCreativeReads(storeId, this.now());
    if (!loaded) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const limit = Math.min(Math.max(query.limit ?? 25, 1), 60);
    return {
      contractVersion: CREATIVES_CONTRACT_VERSION,
      state: loaded.blocked ? ('BLOCKED' as const) : loaded.reads.length > 0 ? ('OK' as const) : ('NO_RESULTS' as const),
      blocked: loaded.blocked,
      window: { from: loaded.window.from, to: loaded.window.to, timezone: loaded.window.timezone, weekStarts: loaded.window.weekStarts },
      method: {
        summary: 'One read per creative from the platform’s own numbers. Hook is the platform’s first checkpoint (3-second plays on Meta, 2-second views on TikTok), hold is what share of those viewers kept watching, and the curve is the quartiles the platform reports. When the video length is known the checkpoints are shown in seconds; otherwise they stay shares of the video. There is no frame analysis and no AI.',
        limit: CHECKPOINT_LIMIT,
        rules: CREATIVE_RULES_CONFIG,
      },
      total: loaded.reads.length,
      items: loaded.reads.slice(0, limit),
    };
  }

  async analysisDetail(storeId: string, adId: string, rawQuery: CreativeAnalysisQuery) {
    const result = await this.analysis(storeId, rawQuery, adId);
    const item = result.items[0];
    if (!item) throw new AppError('No analysis for this ad in the period (not found, or too few impressions)', 404, 'CREATIVE_ANALYSIS_NOT_FOUND');
    return { contractVersion: result.contractVersion, range: result.range, comparison: result.comparison, method: result.method, item, benchmarks: result.benchmarks };
  }
}
export const creativesService = new CreativesService();
