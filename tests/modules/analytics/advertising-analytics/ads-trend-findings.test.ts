import { describe, expect, it, vi } from 'vitest';

import { adsTrendDrafts, type AdsTrendChannel } from '../../../../src/modules/analytics/advertising-analytics/ads-trend-findings.js';
import { createAdsTrendFindingSource } from '../../../../src/modules/analytics/advertising-analytics/ads-trend-findings.source.js';

const channel = (rows: Array<[number, number | null, number | null]>): AdsTrendChannel => ({
  provider: 'META',
  currency: 'USD',
  weeks: rows.map(([spend, purchaseValue, purchases], i) => ({
    from: `2026-11-${String(3 + i * 7).padStart(2, '0')}`,
    to: `2026-11-${String(9 + i * 7).padStart(2, '0')}`,
    spend,
    purchaseValue,
    purchases,
  })),
});
const ids = (c: AdsTrendChannel) => adsTrendDrafts({ channels: [c] }).map((d) => d.ruleId);

describe('ad channel history findings', () => {
  it('flags ROAS and cost per purchase that worsen every week and carries the weekly numbers', () => {
    const drafts = adsTrendDrafts({ channels: [channel([[100, 400, 10], [100, 330, 9], [100, 260, 7], [100, 180, 5]])] });
    expect(drafts.map((d) => d.ruleId).sort()).toEqual(['ads_cost_per_purchase_sustained_rise', 'ads_roas_sustained_decline']);
    const roas = drafts.find((d) => d.ruleId === 'ads_roas_sustained_decline')!;
    expect(roas.evidence).toMatchObject({ weeksCompared: 4, firstWeek: { roas: 4 }, latestWeek: { roas: 1.8 }, movement: { worseWeeks: 3 } });
    expect(roas.summary).toContain('as reported by the platform');
    expect(roas.entityName).toBe('Meta ads');
  });

  it('stays silent for a bounce, an improvement, a thin week, or a week with no reported value', () => {
    expect(ids(channel([[100, 400, 10], [100, 200, 5], [100, 350, 9], [100, 300, 8]]))).toEqual([]);
    expect(ids(channel([[100, 180, 5], [100, 260, 7], [100, 330, 9], [100, 400, 10]]))).toEqual([]);
    expect(ids(channel([[100, 400, 10], [0.2, 330, 9], [100, 260, 7], [100, 180, 5]]))).toEqual([]);
    expect(ids(channel([[100, 400, 10], [100, null, null], [100, 260, 7], [100, 180, 5]]))).toEqual([]);
  });

  it('reads four full weeks per channel from the daily series and ignores mixed currencies', async () => {
    const calendar = (offset: number) => new Date(Date.UTC(2026, 10, 10 + offset)).toISOString().slice(0, 10);
    const rows = (provider: string, currency: string, valuePerDay: (week: number) => number) =>
      Array.from({ length: 28 }, (_, i) => ({ provider, currency, date: calendar(i), spend: 10, purchaseValue: valuePerDay(Math.floor(i / 7)), purchases: 1, impressions: 0, clicks: 0 }));
    const daily = {
      read: vi.fn().mockResolvedValue({
        window: { days: 28, current: { from: '2026-11-10', to: '2026-12-07' }, comparison: { from: '', to: '' } },
        points: [...rows('META', 'USD', (w) => 60 - w * 12), ...rows('TIKTOK', 'USD', () => 40), ...rows('GOOGLE_ADS', 'USD', (w) => 60 - w * 12).map((p, i) => ({ ...p, currency: i % 2 ? 'EUR' : 'USD' }))],
      }),
    };
    const drafts = await createAdsTrendFindingSource({ daily: daily as never })('store', new Date('2026-12-08T10:00:00Z'));
    expect(drafts.map((d) => `${d.externalEntityId}:${d.ruleId}`)).toEqual(['META:ads_roas_sustained_decline']);
    expect(daily.read).toHaveBeenCalledWith('store', expect.objectContaining({ days: 28, breakdown: 'provider' }), new Date('2026-12-07T10:00:00Z'));
  });
});
