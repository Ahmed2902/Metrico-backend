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
      reason: 'The number of different people reached is known per day only. Adding the days up would count the same person more than once.',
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
      reason: 'The number of different people reached is known per day only. Adding the days up would count the same person more than once.',
    },
    videoRetention: {
      supported: false,
      reason:
        'The chart of where viewers stop watching is for Meta videos. For TikTok, see the 2-second and 6-second views of each ad.',
    },
    conversionValue: {
      supported: false,
      reason:
        'TikTok sends its return on ad spend but not the sales value in money, so that value is Unknown.',
    },
    conversionActionBreakdown: AVAILABLE,
    assetLevelDelivery: AVAILABLE,
  },
  GOOGLE_ADS: {
    frequency: {
      supported: false,
      reason: 'How often the same person saw an ad is not read from Google Ads.',
      consequence: 'So Metrico cannot say when a Google ad is worn out.',
    },
    reach: {
      supported: false,
      reason: 'The number of different people reached is known per day only. Adding the days up would count the same person more than once.',
    },
    videoRetention: {
      supported: false,
      reason:
        'Google Ads does not send how many people watch the first 3 seconds of a video. Its own video views are shown for each ad.',
    },
    conversionValue: AVAILABLE,
    conversionActionBreakdown: {
      supported: false,
      reason:
        'Google conversions are read as one total, not split by kind.',
    },
    assetLevelDelivery: {
      supported: false,
      reason: 'Google does not send separate results for each picture or text of an ad.',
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
