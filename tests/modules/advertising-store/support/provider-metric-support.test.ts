import { describe, expect, it } from 'vitest';
import { GoogleAdsAdvertisingEvidenceProvider } from '../../../../src/modules/google-ads/evidence/google-ads.evidence-provider.js';
import {
  MetaAdvertisingEvidenceProvider,
  TikTokAdvertisingEvidenceProvider,
} from '../../../../src/modules/analytics/provider-evidence/advertising.provider.js';
import {
  PAID_MEDIA_METRICS,
  PROVIDER_METRIC_SUPPORT,
  notAvailableFrom,
  supportsMetric,
  unsupportedMetrics,
} from '../../../../src/modules/advertising-store/support/provider-metric-support.js';
import { UnifiedAdvertisingService } from '../../../../src/modules/advertising/read/advertising.service.js';
import { aggregateMeta } from '../../../../src/modules/analytics-core/metrics/analytics.metrics.js';
import { creativeFatigueRule } from '../../../../src/modules/intelligence/rules/intelligence.rules.js';

describe('provider metric support (docs/PROVIDER_CAPABILITY_GAPS.md)', () => {
  it('maps every documented gap to a capability flag', () => {
    // Google Ads: conversion-action segmentation, period reach, asset-level delivery, plus the
    // frequency and video metrics Metrico does not request.
    for (const metric of [
      'conversionActionBreakdown',
      'reach',
      'assetLevelDelivery',
      'frequency',
      'videoRetention',
    ] as const) {
      expect(supportsMetric('GOOGLE_ADS', metric), `GOOGLE_ADS ${metric}`).toBe(false);
    }
    // TikTok: the sales value is read, and kept only where it matches TikTok's own return on ad spend.
    expect(supportsMetric('TIKTOK', 'conversionValue')).toBe(true);
    // Meta reports frequency, video retention and conversion value.
    for (const metric of ['frequency', 'videoRetention', 'conversionValue'] as const) {
      expect(supportsMetric('META', metric)).toBe(true);
    }
  });

  it('gives every unsupported metric a reason', () => {
    for (const provider of Object.keys(PROVIDER_METRIC_SUPPORT) as Array<
      keyof typeof PROVIDER_METRIC_SUPPORT
    >) {
      for (const metric of PAID_MEDIA_METRICS) {
        const support = PROVIDER_METRIC_SUPPORT[provider][metric];
        if (!support.supported)
          expect(support.reason.length, `${provider} ${metric}`).toBeGreaterThan(10);
      }
    }
  });

  it('exposes the flags on every provider capability response', () => {
    expect(new MetaAdvertisingEvidenceProvider().capabilities().metrics).toBe(
      PROVIDER_METRIC_SUPPORT.META,
    );
    expect(new TikTokAdvertisingEvidenceProvider().capabilities().metrics).toBe(
      PROVIDER_METRIC_SUPPORT.TIKTOK,
    );
    const google = new GoogleAdsAdvertisingEvidenceProvider().capabilities();
    expect(google.metrics).toBe(PROVIDER_METRIC_SUPPORT.GOOGLE_ADS);
    expect(google.supportsVideoRetention).toBe(false);
  });

  it('represents an unsupported metric as Not available, never as a number', () => {
    expect(notAvailableFrom('GOOGLE_ADS', 'frequency')).toEqual({
      value: null,
      state: 'NOT_AVAILABLE',
      provider: 'GOOGLE_ADS',
      metric: 'frequency',
    });
    expect(notAvailableFrom('META', 'frequency')).toBeNull();
    expect(unsupportedMetrics('META').map((gap) => gap.metric)).toEqual(['reach']);
  });
});

describe('unsupported metrics are never returned as 0', () => {
  const row = (frequency: number | null, impressions: number) => ({
    spend: 10,
    impressions,
    clicks: 5,
    frequency,
    actions: [],
  });

  it('frequency is Unknown when no row reports it', () => {
    const metrics = aggregateMeta([row(null, 1_000), row(null, 2_000)] as never);
    expect(metrics.averageDailyFrequency).toBeNull();
  });

  it('a provider without frequency does not drag a blended frequency towards 0', () => {
    // 1,000 impressions at frequency 2 (Meta) next to 9,000 impressions with no frequency (Google).
    const metrics = aggregateMeta([row(2, 1_000), row(null, 9_000)] as never);
    expect(metrics.averageDailyFrequency).toBe(2);
  });

  it('conversion metrics a provider does not report stay null instead of 0', () => {
    const metrics = aggregateMeta([
      { ...row(null, 1_000), conversionsAvailable: false, conversionValueAvailable: false },
    ] as never);
    expect(metrics.purchases).toBeNull();
    expect(metrics.purchaseValue).toBeNull();
  });
});

describe('creative fatigue needs frequency', () => {
  const window = (frequency: number | null) => ({
    impressions: 50_000,
    frequency,
    ctr: frequency === null || frequency > 2 ? 0.02 : 0.03,
    cpa: frequency === null || frequency > 2 ? 36 : 25,
    roas: frequency === null || frequency > 2 ? 2.9 : 4,
    spend: 500,
    clicks: 1_000,
    purchases: 20,
    purchaseValue: 1_450,
    cpc: 0.5,
    cpm: 10,
  });

  it('does not run when frequency is not available for the provider', () => {
    const evidence = {
      entityId: 'creative-1',
      externalEntityId: 'creative-ext-1',
      name: 'Creative',
      spendShare: 0.5,
      current: window(null),
      comparison: window(null),
    };
    expect(creativeFatigueRule(evidence as never)).toBeNull();
  });
});

describe('data quality names the metrics a selected provider cannot report', () => {
  it('adds one METRIC_UNAVAILABLE note per unsupported metric of each selected provider', () => {
    const service = new UnifiedAdvertisingService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const account = (provider: 'META' | 'GOOGLE_ADS') => ({
      id:
        provider === 'META'
          ? '11111111-1111-4111-8111-111111111111'
          : '22222222-2222-4222-8222-222222222222',
      provider,
      providerEntityId: provider === 'META' ? 'act_1' : '1234567890',
      name: provider,
      status: 'ACTIVE',
      currency: 'USD',
      timezone: 'UTC',
      lastSyncedAt: new Date(),
    });
    const items = (
      service as unknown as {
        dataQuality(
          input: unknown,
        ): Array<{ code: string; provider?: string; metrics?: { metric: string } }>;
      }
    ).dataQuality({
      states: [],
      allSelectedAccounts: [account('META'), account('GOOGLE_ADS')],
      scopedAccounts: [account('META'), account('GOOGLE_ADS')],
      rows: [],
      requestedProvider: 'ALL',
      now: new Date(),
    });
    const unavailable = items.filter((item) => item.code === 'METRIC_UNAVAILABLE');
    expect(unavailable.every((item) => item.provider === 'GOOGLE_ADS')).toBe(true);
    expect(unavailable.map((item) => item.metrics?.metric).sort()).toEqual([
      'assetLevelDelivery',
      'conversionActionBreakdown',
      'frequency',
      'videoRetention',
    ]);
  });
});
