import { describe, expect, it } from 'vitest';

import { assessReadiness, REPORT_TYPES, type SourceReadiness, type SourceState } from '../../../src/modules/reports/report-readiness.js';

const src = (over: Partial<Record<SourceReadiness['source'], SourceState>> = {}): SourceReadiness[] =>
  (['SHOPIFY', 'COURIER', 'META', 'TIKTOK', 'GOOGLE_ADS'] as const).map((source) => ({ source, state: over[source] ?? 'READY', lastSuccessAt: null }));

describe('report readiness (RPT-12, AHM-215)', () => {
  it('everything ready is COMPLETE with nothing missing', () => {
    const r = assessReadiness(REPORT_TYPES.WEEKLY_BUSINESS_REVIEW!, src());
    expect(r).toMatchObject({ completeness: 'COMPLETE', missing: [], withheld: [] });
    expect(r.produce).toEqual(['money', 'commerce', 'fulfilment', 'courierOutcomes', 'dataQuality']);
  });

  it('Shopify only: courier sections are withheld and listed, the rest is produced (PARTIAL)', () => {
    const r = assessReadiness(REPORT_TYPES.WEEKLY_BUSINESS_REVIEW!, src({ COURIER: 'NOT_CONNECTED' }));
    expect(r.completeness).toBe('PARTIAL');
    expect(r.produce).toEqual(['money', 'commerce', 'fulfilment', 'dataQuality']);
    expect(r.withheld).toEqual(['courierOutcomes']);
    expect(r.missing).toEqual([{ section: 'courierOutcomes', source: 'COURIER', state: 'NOT_CONNECTED', severity: 'WITHHELD', reason: 'The courier (Bosta) is not connected' }]);
  });

  it('disconnected ad providers never affect a Shopify-only report', () => {
    const r = assessReadiness(REPORT_TYPES.MONEY_SUMMARY!, src({ META: 'NOT_CONNECTED', TIKTOK: 'NOT_CONNECTED', GOOGLE_ADS: 'NOT_CONNECTED' }));
    expect(r).toMatchObject({ completeness: 'COMPLETE', missing: [] });
  });

  it('an ads report needs one ad account: the others are not missed, a connected one with a problem is said', () => {
    const none = { META: 'NOT_CONNECTED', TIKTOK: 'NOT_CONNECTED', GOOGLE_ADS: 'NOT_CONNECTED' } as const;
    const of = (over: Parameters<typeof src>[0]) => assessReadiness(REPORT_TYPES.ADS_REPORT!, src(over));
    expect(of(none)).toMatchObject({ completeness: 'BLOCKED', produce: [], missing: [{ state: 'NOT_CONNECTED', severity: 'WITHHELD', reason: 'No ad account is connected' }] });
    expect(of({ ...none, TIKTOK: 'READY' })).toMatchObject({ completeness: 'COMPLETE', produce: ['adsReport'], missing: [] });
    expect(of({ ...none, TIKTOK: 'NEVER_SYNCED' })).toMatchObject({ completeness: 'BLOCKED', missing: [{ source: 'TIKTOK', state: 'NEVER_SYNCED', severity: 'WITHHELD' }] });
    expect(of({ ...none, META: 'STALE' })).toMatchObject({ completeness: 'PARTIAL', produce: ['adsReport'], missing: [{ source: 'META', state: 'STALE', severity: 'DISCLOSED' }] });
  });

  it('required Shopify missing blocks every Shopify section; the report is BLOCKED when nothing can be produced', () => {
    const r = assessReadiness(REPORT_TYPES.MONEY_SUMMARY!, src({ SHOPIFY: 'NEEDS_ATTENTION' }));
    expect(r.completeness).toBe('BLOCKED');
    expect(r.produce).toEqual([]);
    const weekly = assessReadiness(REPORT_TYPES.WEEKLY_BUSINESS_REVIEW!, src({ SHOPIFY: 'NEVER_SYNCED' }));
    expect(weekly.completeness).toBe('PARTIAL');
    expect(weekly.produce).toEqual(['courierOutcomes', 'dataQuality']);
    expect(weekly.withheld).toEqual(['money', 'commerce', 'fulfilment']);
  });

  it('a stale required source is produced but disclosed, not withheld, and not mistaken for a missing one', () => {
    const r = assessReadiness(REPORT_TYPES.MONEY_SUMMARY!, src({ SHOPIFY: 'STALE' }));
    expect(r.completeness).toBe('PARTIAL');
    expect(r.produce).toEqual(['money', 'commerce']);
    expect(r.missing[0]).toMatchObject({ state: 'STALE', severity: 'DISCLOSED' });
    expect(r.missing[0]!.reason).toMatch(/not synced recently/);
  });

  it('every unready state has its own reason, and an unknown source counts as not connected', () => {
    const reasons = (['NOT_CONNECTED', 'NEVER_SYNCED', 'NEEDS_ATTENTION', 'STALE'] as const).map(
      (state) => assessReadiness(REPORT_TYPES.DELIVERY_SUMMARY!, src({ COURIER: state })).missing[0]!.reason,
    );
    expect(new Set(reasons).size).toBe(4);
    expect(assessReadiness(REPORT_TYPES.DELIVERY_SUMMARY!, [{ source: 'SHOPIFY', state: 'READY', lastSuccessAt: null }]).missing[0]!.state).toBe('NOT_CONNECTED');
  });
});
