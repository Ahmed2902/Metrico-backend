/**
 * Top creatives of the week (AHM-190). Pure: ad figures for two equal windows go in, a labelled ranking comes out.
 *
 * Ranking basis, per ad:
 *  - SHOPIFY_LAST_TOUCH_PURCHASES: Metrico's first-party pixel saw this ad as the last touch before a Shopify purchase.
 *    Used whenever the ad has first-party attribution for the window (even when the count is 0, which is a real result).
 *  - PROVIDER_REPORTED_PURCHASES: the ad platform's own purchase count. Used otherwise. Platforms count differently
 *    from Shopify, so an item on this basis is labelled and never presented as Shopify truth.
 *  - An ad whose platform does not report purchases and has no first-party attribution has no result. It is left out
 *    of the ranking and counted.
 *
 * A missing number is null, never 0. No provider write call exists anywhere in this module.
 */
import { creativeFatigueSignals, type CreativeFatigueSignals } from '../intelligence/index.js';

export type CreativeProvider = 'META' | 'TIKTOK' | 'GOOGLE_ADS';
export type RankingBasis = 'SHOPIFY_LAST_TOUCH_PURCHASES' | 'PROVIDER_REPORTED_PURCHASES';

export const MIN_RANKED_IMPRESSIONS = 500;
export const BASIS_LABELS: Record<RankingBasis, string> = {
  SHOPIFY_LAST_TOUCH_PURCHASES: 'Shopify purchases where this ad was the last touch (Metrico Pixel)',
  PROVIDER_REPORTED_PURCHASES: 'Purchases reported by the ad platform (not Shopify truth)',
};

export interface AdWindowMetrics {
  spend: number;
  impressions: number;
  clicks: number;
  /** Null when the platform reported no purchase count for any day in the window. */
  purchases: number | null;
  /** Impression-weighted mean of the daily frequency. Null when the platform reports none. */
  frequency: number | null;
}

export interface CreativeAdInput {
  adId: string;
  provider: CreativeProvider;
  name: string;
  status: string | null;
  format: string | null;
  currency: string | null;
  campaign: { id: string; name: string } | null;
  creative: { name: string | null; title: string | null; body: string | null; callToAction: string | null; imageUrl: string | null; thumbnailUrl: string | null; hasVideo: boolean } | null;
  current: AdWindowMetrics;
  previous: AdWindowMetrics;
  /** Last-touch purchase sessions from the first-party pixel in the current window. Null when the ad has no first-party attribution. */
  firstPartyPurchases: number | null;
}

export interface TopCreative {
  rank: number;
  adId: string;
  provider: CreativeProvider;
  name: string;
  status: string | null;
  format: string | null;
  campaign: { id: string; name: string } | null;
  creative: { title: string | null; body: string | null; callToAction: string | null; imageUrl: string | null; thumbnailUrl: string | null; hasVideo: boolean } | null;
  currency: string | null;
  spend: number;
  impressions: number;
  clicks: number;
  ctr: number | null;
  frequency: number | null;
  result: { basis: RankingBasis; basisLabel: string; purchases: number; costPerPurchase: number | null; providerReportedPurchases: number | null };
  fatigue: CreativeFatigueSignals;
}

const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;
const ctrOf = (m: AdWindowMetrics) => (m.impressions > 0 ? m.clicks / m.impressions : null);
const cpaOf = (m: AdWindowMetrics) => (m.purchases !== null && m.purchases > 0 ? m.spend / m.purchases : null);
const text = (value: string | null, max: number) => (value === null ? null : value.length > max ? `${value.slice(0, max - 1)}…` : value);

export function rankTopCreatives(ads: CreativeAdInput[], opts: { limit: number }) {
  // Share of paid spend per currency, so the fatigue gate is the same one the finding rule uses.
  const spendByCurrency = new Map<string, number>();
  for (const ad of ads) spendByCurrency.set(ad.currency ?? '', (spendByCurrency.get(ad.currency ?? '') ?? 0) + ad.current.spend);

  let withoutResult = 0;
  let belowImpressions = 0;
  const ranked: Array<Omit<TopCreative, 'rank'>> = [];
  for (const ad of ads) {
    if (ad.current.impressions <= 0 && ad.current.spend <= 0) continue;
    if (ad.current.impressions < MIN_RANKED_IMPRESSIONS) {
      belowImpressions += 1;
      continue;
    }
    const firstParty = ad.firstPartyPurchases !== null;
    const purchases = firstParty ? ad.firstPartyPurchases : ad.current.purchases;
    if (purchases === null) {
      withoutResult += 1;
      continue;
    }
    if (purchases <= 0) continue;
    const total = spendByCurrency.get(ad.currency ?? '') ?? 0;
    const spendShare = total > 0 ? ad.current.spend / total : 0;
    ranked.push({
      adId: ad.adId,
      provider: ad.provider,
      name: ad.name,
      status: ad.status,
      format: ad.format,
      campaign: ad.campaign,
      creative: ad.creative ? { title: text(ad.creative.title, 150), body: text(ad.creative.body, 300), callToAction: ad.creative.callToAction, imageUrl: ad.creative.imageUrl, thumbnailUrl: ad.creative.thumbnailUrl, hasVideo: ad.creative.hasVideo } : null,
      currency: ad.currency,
      spend: round(ad.current.spend, 2),
      impressions: ad.current.impressions,
      clicks: ad.current.clicks,
      ctr: ctrOf(ad.current) === null ? null : round(ctrOf(ad.current)!),
      frequency: ad.current.frequency === null ? null : round(ad.current.frequency, 2),
      result: {
        basis: firstParty ? 'SHOPIFY_LAST_TOUCH_PURCHASES' : 'PROVIDER_REPORTED_PURCHASES',
        basisLabel: BASIS_LABELS[firstParty ? 'SHOPIFY_LAST_TOUCH_PURCHASES' : 'PROVIDER_REPORTED_PURCHASES'],
        purchases,
        costPerPurchase: purchases > 0 && ad.current.spend > 0 ? round(ad.current.spend / purchases, 2) : null,
        providerReportedPurchases: ad.current.purchases,
      },
      fatigue: creativeFatigueSignals(
        { impressions: ad.current.impressions, spend: ad.current.spend, frequency: ad.current.frequency, ctr: ctrOf(ad.current), cpa: cpaOf(ad.current), roas: null },
        { impressions: ad.previous.impressions, spend: ad.previous.spend, frequency: ad.previous.frequency, ctr: ctrOf(ad.previous), cpa: cpaOf(ad.previous), roas: null },
        spendShare,
      ),
    });
  }
  ranked.sort((a, b) => b.result.purchases - a.result.purchases || (a.result.costPerPurchase ?? Infinity) - (b.result.costPerPurchase ?? Infinity) || b.spend - a.spend || a.adId.localeCompare(b.adId));
  const items: TopCreative[] = ranked.slice(0, opts.limit).map((item, i) => ({ rank: i + 1, ...item }));
  const bases = new Set(items.map((i) => i.result.basis));
  return {
    items,
    ranked: ranked.length,
    mixedBasis: bases.size > 1,
    excluded: { withoutResult, belowImpressions },
  };
}
