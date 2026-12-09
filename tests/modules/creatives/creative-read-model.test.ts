import { describe, expect, it } from 'vitest';

import { buildCreativeRead, buildCreativeReads, CHECKPOINT_LIMIT } from '../../../src/modules/creatives/creative-read-model.js';
import { creative, week } from './creative-fixtures.js';

describe('buildCreativeRead', () => {
  it('reads hook, hold and the curve, and translates the checkpoints into seconds when the length is known', () => {
    const read = buildCreativeRead(creative());
    expect(read.media).toBe('VIDEO');
    expect(read.video).toMatchObject({ state: 'KNOWN', hookSeconds: 3, hookRate: 0.3, holdRate: 0.4, lengthSeconds: 20 });
    // Plays 4,000: 25% point 2,400 → 0.6, 50% 1,800 → 0.45, 100% 900 → 0.225.
    expect(read.video?.curve.map((p) => [p.at, p.reachedRate, p.atSeconds])).toEqual([
      [0.25, 0.6, 5],
      [0.5, 0.45, 10],
      [0.75, 0.35, 15],
      [0.95, 0.25, 19],
      [1, 0.225, 20],
    ]);
    // The biggest fall is 25% → 50% is 25%, 50→75 is 22%, start→25 is 40%: the first quarter.
    expect(read.video?.largestDrop).toEqual({ stage: 'START_TO_25', rate: 0.4, fromSeconds: 0, toSeconds: 5 });
    expect(read.video?.averageWatchSeconds).toBe(9);
    expect(read.video?.averageWatchShare).toBe(0.45);
    expect(read.evidence.level).toBe('HIGH');
    expect(read.evidence.limits).toContain(CHECKPOINT_LIMIT);
  });

  it('keeps seconds Unknown, never 0, when the video length is not known, and says so', () => {
    const read = buildCreativeRead(creative({ videoLengthSeconds: null }));
    expect(read.video?.lengthSeconds).toBeNull();
    expect(read.video?.averageWatchShare).toBeNull();
    expect(read.video?.curve.every((p) => p.atSeconds === null && p.reachedRate !== null)).toBe(true);
    expect(read.video?.largestDrop).toMatchObject({ stage: 'START_TO_25', fromSeconds: null, toSeconds: null });
    expect(read.evidence.level).toBe('MEDIUM');
    expect(read.evidence.limits.join(' ')).toContain('video length is not known');
  });

  it('says "not enough views" instead of rates when the plays are too few', () => {
    const read = buildCreativeRead(creative({ weeks: [week(), week(), week(), week({ video: { plays: 60, hookViews: 40, holdViews: 10 } })] }));
    expect(read.video).toMatchObject({ state: 'INSUFFICIENT_SAMPLE', hookRate: null, holdRate: null, curve: [], largestDrop: null });
    expect(read.evidence.level).toBe('LOW');
    expect(read.evidence.limits.join(' ')).toContain('Fewer than 100 plays');
  });

  it('judges no rate on a creative with too few impressions', () => {
    const read = buildCreativeRead(creative({ weeks: [week(), week(), week(), week({ impressions: 400, clicks: 5, linkClicks: 4 })] }));
    expect(read.current.ctr).toBeNull();
    expect(read.evidence.level).toBe('LOW');
  });

  it('is an image creative with no video section when it has no video', () => {
    const image = week({ video: { plays: null, hookViews: null, holdViews: null, p25: null, p50: null, p75: null, p95: null, p100: null, avgWatchSecondsWeighted: null } });
    const read = buildCreativeRead(creative({ hasVideo: false, weeks: [image, image, image, image] }));
    expect(read.media).toBe('IMAGE');
    expect(read.video).toBeNull();
    expect(read.current.ctr).toBe(0.015);
    expect(read.evidence.limits).not.toContain(CHECKPOINT_LIMIT);
  });

  it('lowers evidence to MEDIUM inside the first week, and when the age is unknown', () => {
    expect(buildCreativeRead(creative({ ageDays: 3 })).evidence.level).toBe('MEDIUM');
    const unknown = buildCreativeRead(creative({ ageDays: null }));
    expect(unknown.evidence.level).toBe('MEDIUM');
    expect(unknown.ageDays).toBeNull();
  });

  it('carries a weekly series for fatigue, oldest first, with null where a week has no rate', () => {
    const read = buildCreativeRead(
      creative({ weeks: [week({ frequency: 1.2 }), week({ frequency: 1.5 }), week({ frequency: 1.9 }), week({ impressions: 300, frequency: null })] }),
    );
    expect(read.series.map((w) => w.frequency)).toEqual([1.2, 1.5, 1.9, null]);
    expect(read.series[0]).toMatchObject({ weekStart: '2026-11-18', hookRate: 0.3, ctr: 0.015 });
    expect(read.series[3]?.ctr).toBeNull();
  });
});

describe('buildCreativeReads', () => {
  it('gives each creative its share of its platform spend, largest first', () => {
    const reads = buildCreativeReads([
      creative({ creativeId: 'small', weeks: [week(), week(), week(), week({ spend: 50 })] }),
      creative({ creativeId: 'big', weeks: [week(), week(), week(), week({ spend: 150 })] }),
      creative({ creativeId: 'tiktok', provider: 'TIKTOK', weeks: [week(), week(), week(), week({ spend: 999 })] }),
    ]);
    expect(reads.map((r) => r.creativeId)).toEqual(['tiktok', 'big', 'small']);
    expect(reads.find((r) => r.creativeId === 'big')?.current.spendShare).toBe(0.75);
    expect(reads.find((r) => r.creativeId === 'small')?.current.spendShare).toBe(0.25);
    expect(reads.find((r) => r.creativeId === 'tiktok')?.current.spendShare).toBe(1);
  });
});
