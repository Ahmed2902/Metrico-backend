import { describe, expect, it } from 'vitest';

import { GOOGLE_VIDEO_FIELDS, googleVideoMetrics } from '../../../../src/modules/google-ads/shared/google-ads.utils.js';

describe('Google Ads video metrics (AHM-243)', () => {
  it('asks for views, view rate and the four quartiles', () => {
    for (const field of ['video_views', 'video_view_rate', 'video_quartile_p25_rate', 'video_quartile_p50_rate', 'video_quartile_p75_rate', 'video_quartile_p100_rate']) {
      expect(GOOGLE_VIDEO_FIELDS).toContain(`metrics.${field}`);
    }
  });

  it('stores what Google returned, reading int64 strings and doubles', () => {
    expect(googleVideoMetrics({ videoViews: '1500', videoViewRate: 0.15, videoQuartileP25Rate: 0.2, videoQuartileP50Rate: 0.1, videoQuartileP75Rate: 0.05, videoQuartileP100Rate: 0.02 })).toEqual({
      views: 1500, viewRate: 0.15, p25Rate: 0.2, p50Rate: 0.1, p75Rate: 0.05, p100Rate: 0.02,
    });
  });

  it('treats an all-zero row (a campaign that runs no video) as no video, never as a measurement', () => {
    expect(googleVideoMetrics({ videoViews: '0', videoViewRate: 0, videoQuartileP25Rate: 0 })).toBeNull();
    expect(googleVideoMetrics({})).toBeNull();
  });

  it('keeps a field Google left out as null, and ignores values that are not numbers', () => {
    expect(googleVideoMetrics({ videoViews: '10', videoViewRate: 'abc', videoQuartileP100Rate: -1 })).toEqual({ views: 10, viewRate: null, p25Rate: null, p50Rate: null, p75Rate: null, p100Rate: null });
  });
});
