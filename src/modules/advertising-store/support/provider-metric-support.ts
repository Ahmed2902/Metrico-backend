import type { AdvertisingPlatform } from '../advertising.types.js';

/**
 * Which paid-media metrics each provider can actually give us. One source of truth, taken from
 * `docs/PROVIDER_CAPABILITY_GAPS.md`: a metric a provider does not report is **Unknown** for that
 * provider, never 0, and it is never filled in from a different provider's definition.
 */
export const PAID_MEDIA_METRICS = [
  'frequency',
  'reach',
  'videoRetention',
  'conversionValue',
  'conversionActionBreakdown',
  'assetLevelDelivery',
] as const;

export type PaidMediaMetric = (typeof PAID_MEDIA_METRICS)[number];

export type MetricSupport =
  | { supported: true }
  | { supported: false; reason: string; consequence?: string };

const AVAILABLE: MetricSupport = { supported: true };

export const PROVIDER_METRIC_SUPPORT: Record<AdvertisingPlatform, Record<PaidMediaMetric, MetricSupport>> = {
  META: {
    frequency: AVAILABLE,
    reach: {
      supported: false,
      reason: 'Daily reach cannot be safely summed or deduplicated across a period.',
    },
    videoRetention: AVAILABLE,
    conversionValue: AVAILABLE,
    conversionActionBreakdown: AVAILABLE,
    assetLevelDelivery: AVAILABLE,
  },
  TIKTOK: {
    frequency: AVAILABLE,
    reach: {
      supported: false,
      reason: 'Daily reach cannot be safely summed or deduplicated across a period.',
    },
    videoRetention: {
      supported: false,
      reason:
        'Creative video-retention analysis is built for Meta only; TikTok video counts are stored but not analysed.',
    },
    conversionValue: {
      supported: false,
      reason:
        'TikTok reports a payment rate and ROAS but no monetary conversion value; a rate is never converted to money.',
    },
    conversionActionBreakdown: AVAILABLE,
    assetLevelDelivery: AVAILABLE,
  },
  GOOGLE_ADS: {
    frequency: {
      supported: false,
      reason: 'Metrico does not request a frequency metric from Google Ads.',
      consequence: 'Creative fatigue (frequency plus CTR) is not evaluated for Google Ads.',
    },
    reach: {
      supported: false,
      reason: 'Period reach is unavailable because daily reach is non-additive.',
    },
    videoRetention: {
      supported: false,
      reason:
        'Google Ads reports video views and watch quartiles per impression, not per play, and has no 3-second hook or hold rate. They are shown for ad-level video, not as Meta-style retention.',
    },
    conversionValue: AVAILABLE,
    conversionActionBreakdown: {
      supported: false,
      reason:
        'Conversions are not segmented by conversion action; that would multiply rows and provider read budget.',
    },
    assetLevelDelivery: {
      supported: false,
      reason: 'Google assets are exposed as creative entities; asset-level delivery metrics are not claimed.',
    },
  },
};

export function metricSupport(provider: AdvertisingPlatform, metric: PaidMediaMetric): MetricSupport {
  return PROVIDER_METRIC_SUPPORT[provider][metric];
}

export function supportsMetric(provider: AdvertisingPlatform, metric: PaidMediaMetric): boolean {
  return metricSupport(provider, metric).supported;
}

/** Unsupported metrics of one provider, for capability responses and data-quality notes. */
export function unsupportedMetrics(provider: AdvertisingPlatform) {
  return PAID_MEDIA_METRICS.flatMap((metric) => {
    const support = metricSupport(provider, metric);
    return support.supported ? [] : [{ metric, ...support }];
  });
}

/** Display form of an unsupported metric: explicit, and never a number. */
export function notAvailableFrom(provider: AdvertisingPlatform, metric: PaidMediaMetric) {
  return supportsMetric(provider, metric)
    ? null
    : { value: null, state: 'NOT_AVAILABLE' as const, provider, metric };
}
