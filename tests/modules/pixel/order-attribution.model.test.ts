import { describe, expect, it } from 'vitest';

import { ATTRIBUTION_SOURCE, computeOrderAttribution, versionReason, type StoredTouch } from '../../../src/modules/pixel/attribution/order-attribution.model.js';

const placed = new Date('2026-03-10T12:00:00.000Z');
const at = (iso: string) => new Date(iso);
const touch = (over: Partial<StoredTouch> = {}): StoredTouch => ({
  sessionId: 's1', ordinal: 1, eventAt: at('2026-03-09T10:00:00.000Z'), source: 'META',
  acquisitionChannel: 'PAID_SOCIAL', acquisitionProvider: 'META', acquisitionBasis: 'CLICK_ID', acquisitionPaid: true,
  utmSource: 'meta', utmMedium: 'paid', utmCampaign: 'spring',
  metaClickId: null, googleClickId: null, googleBraidedClickId: null, googleWebBraidedClickId: null, tiktokClickId: null,
  metaCampaignExternalId: null, metaAdSetExternalId: null, metaAdExternalId: null,
  tiktokCampaignExternalId: null, tiktokAdGroupExternalId: null, tiktokAdExternalId: null, ...over,
});
const direct = (over: Partial<StoredTouch> = {}) => touch({ source: 'DIRECT', acquisitionChannel: 'DIRECT', acquisitionProvider: null, acquisitionPaid: false, acquisitionBasis: 'NO_REFERRER', utmSource: null, utmMedium: null, utmCampaign: null, ...over });

describe('computeOrderAttribution', () => {
  it('credits the latest non-direct touch, even when a direct visit came after it', () => {
    const result = computeOrderAttribution({
      orderPlacedAt: placed,
      touches: [touch({ eventAt: at('2026-03-08T10:00:00.000Z'), acquisitionChannel: 'ORGANIC_SOCIAL', acquisitionPaid: false }), touch(), direct({ sessionId: 's2', eventAt: at('2026-03-10T11:00:00.000Z') })],
    });
    expect(result).toMatchObject({ state: 'ATTRIBUTED', channel: 'PAID_SOCIAL', provider: 'META', paid: true, source: ATTRIBUTION_SOURCE, model: 'LAST_NON_DIRECT' });
    expect(result.touches).toHaveLength(3);
    expect(result.touches[result.winningIndex!]!.sessionId).toBe('s1');
  });

  it('is DIRECT_ONLY when every touch was direct, and NO_TOUCHES (not a guess) when there were none', () => {
    expect(computeOrderAttribution({ orderPlacedAt: placed, touches: [direct()] })).toMatchObject({ state: 'DIRECT_ONLY', channel: 'DIRECT' });
    expect(computeOrderAttribution({ orderPlacedAt: placed, touches: [] })).toMatchObject({ state: 'NO_TOUCHES', channel: null, winningIndex: null, paid: null });
  });

  it('ignores touches outside the lookback window and touches after the order', () => {
    const result = computeOrderAttribution({
      orderPlacedAt: placed,
      lookbackDays: 7,
      touches: [touch({ eventAt: at('2026-03-01T10:00:00.000Z') }), touch({ sessionId: 's3', eventAt: at('2026-03-10T13:00:00.000Z') })],
    });
    expect(result.state).toBe('NO_TOUCHES');
    // A touch a few minutes after the order stamp (checkout finishing) still counts.
    const grace = computeOrderAttribution({ orderPlacedAt: placed, touches: [touch({ eventAt: at('2026-03-10T12:05:00.000Z') })] });
    expect(grace.state).toBe('ATTRIBUTED');
  });

  it('never stores a click ID, only which kinds were present', () => {
    const result = computeOrderAttribution({
      orderPlacedAt: placed,
      touches: [touch({ metaClickId: 'fb.1.SECRET-CLICK', googleClickId: 'gclid-SECRET', metaAdExternalId: '777' })],
    });
    const text = JSON.stringify(result);
    expect(text).not.toContain('SECRET');
    expect(result.touches[0]).toMatchObject({ clickIdKinds: ['META', 'GOOGLE'], adExternalId: '777' });
  });

  it('gives the same hash for the same evidence and a different one when a touch is added', () => {
    const base = computeOrderAttribution({ orderPlacedAt: placed, touches: [touch()] });
    expect(computeOrderAttribution({ orderPlacedAt: placed, touches: [touch()] }).inputHash).toBe(base.inputHash);
    const late = computeOrderAttribution({ orderPlacedAt: placed, touches: [touch(), touch({ sessionId: 's2', eventAt: at('2026-03-10T09:00:00.000Z'), acquisitionChannel: 'PAID_SEARCH', acquisitionProvider: 'GOOGLE' })] });
    expect(late.inputHash).not.toBe(base.inputHash);
    expect(late.channel).toBe('PAID_SEARCH');
  });

  it('names why a version was written', () => {
    const a = computeOrderAttribution({ orderPlacedAt: placed, touches: [touch()] });
    const b = computeOrderAttribution({ orderPlacedAt: placed, touches: [touch(), touch({ sessionId: 's2', eventAt: at('2026-03-10T09:00:00.000Z') })] });
    const removed = computeOrderAttribution({ orderPlacedAt: placed, touches: [] });
    expect(versionReason(null, a)).toBe('INITIAL');
    expect(versionReason(a, b)).toBe('LATE_TOUCH');
    expect(versionReason(b, removed)).toBe('CHANGED_INPUT');
    // A late touch earlier in the same session shifts the ordinals but is still the only new one.
    const shifted = computeOrderAttribution({ orderPlacedAt: placed, touches: [touch({ ordinal: 2 }), touch({ ordinal: 1, eventAt: at('2026-03-08T10:00:00.000Z') })] });
    expect(versionReason(a, shifted)).toBe('LATE_TOUCH');
  });
});
