import { describe, expect, it } from 'vitest';

import { arrange, budgetUse, buildRow, funnelOf, statusGroup, type DayFact, type ManagerIdentity } from '../../../src/modules/advertising/manager/ad-manager.js';

const identity = (o: Partial<ManagerIdentity> = {}): ManagerIdentity => ({ id: 'c1', name: 'Campaign', status: 'ACTIVE', effectiveStatus: 'ACTIVE', provider: 'META', accountName: 'A', currency: 'USD', objective: 'SALES', budgetAmount: 100, budgetMode: 'DAILY', campaign: null, media: null, ...o });
const fact = (date: string, o: Partial<DayFact> = {}): DayFact => ({ date, spend: 50, impressions: 1000, reach: 800, clicks: 30, conversions: 2, conversionValue: 200, funnel: { addToCart: 10, landingPageViews: 20, linkClicks: 25, outboundClicks: 22, video3s: 300, thruplay: 90 }, ...o });
const dates = ['2026-12-01', '2026-12-02', '2026-12-03'];

describe('ad manager rows', () => {
  it('computes columns from sums and keeps a day without a row as null in the series', () => {
    const row = buildRow(identity(), [fact('2026-12-01'), fact('2026-12-03')], { dates });
    expect(row).toMatchObject({ spend: 100, results: 4, revenue: 400, roas: 4, costPerResult: 25, costPerAddToCart: 5, cpm: 50, ctrLink: 0.025, lpvRate: 0.8, atcRate: 0.5, cvr: 0.1, daysLive: 2, activity: 'SPENDING' });
    expect(row.spendSeries.map((d) => d.spend)).toEqual([50, null, 50]);
    expect(row.creative).toMatchObject({ threeSecondViewRate: 0.3, holdRate: 0.3, outboundCtr: 0.022, clickToPurchase: 0.08, averageOrder: 100 });
  });
  it('shows reach and frequency for a single day only (not additive across days)', () => {
    expect(buildRow(identity(), [fact('2026-12-01')], { dates: ['2026-12-01'] })).toMatchObject({ reach: 800, frequency: 1.25 });
    expect(buildRow(identity(), [fact('2026-12-01')], { dates })).toMatchObject({ reach: null, frequency: null });
  });
  it('keeps unreported figures null, never 0', () => {
    const row = buildRow(identity(), [fact('2026-12-01', { conversions: null, conversionValue: null, funnel: null })], { dates });
    expect(row).toMatchObject({ results: null, revenue: null, roas: null, costPerResult: null, costPerAddToCart: null, ctrLink: null, cvr: null });
    expect(buildRow(identity(), [], { dates })).toMatchObject({ spend: 0, activity: 'NO_SPEND', roas: null, cpm: null });
  });
  it('budget use: daily budget over the days in range, lifetime as is, none when no budget', () => {
    expect(budgetUse(150, 100, 'DAILY', 3)).toBe(0.5);
    expect(budgetUse(150, 600, 'LIFETIME', 3)).toBe(0.25);
    expect(budgetUse(150, null, 'DAILY', 3)).toBeNull();
    expect(budgetUse(150, 100, null, 3)).toBeNull();
  });
  it('reads Meta funnel actions and leaves missing ones null', () => {
    expect(funnelOf({ actions: [{ action_type: 'add_to_cart', value: '4' }, { action_type: 'landing_page_view', value: 9 }], inlineLinkClicks: 12 })).toMatchObject({ addToCart: 4, landingPageViews: 9, linkClicks: 12, video3s: null });
    expect(funnelOf({ actions: [] })?.addToCart).toBeNull();
    expect(funnelOf(null)).toBeNull();
  });
  it('groups statuses across platforms', () => {
    expect([statusGroup('ACTIVE', null), statusGroup(null, 'ENABLE'), statusGroup('CAMPAIGN_PAUSED', null), statusGroup('ARCHIVED', null)]).toEqual(['ACTIVE', 'ACTIVE', 'PAUSED', 'OTHER']);
  });
});

describe('ad manager list', () => {
  const rows = [
    buildRow(identity({ id: 'a', name: 'A' }), [fact('2026-12-01', { spend: 10 })], { dates }),
    buildRow(identity({ id: 'b', name: 'B', provider: 'TIKTOK', effectiveStatus: 'PAUSED' }), [fact('2026-12-01', { spend: 90 })], { dates }),
    buildRow(identity({ id: 'c', name: 'C' }), [], { dates }),
  ];
  const base = { status: 'ALL', activity: 'ALL', provider: 'ALL', sort: 'spend', direction: 'desc', page: 1, limit: 2, singleDay: false } as const;
  it('sorts, paginates, and counts per platform, status and activity', () => {
    const out = arrange(rows, base);
    expect(out.items.map((r) => r.id)).toEqual(['b', 'a']);
    expect(out.total).toBe(3);
    expect(out.counts).toEqual({ byProvider: { META: 2, TIKTOK: 1 }, byStatus: { ACTIVE: 2, PAUSED: 1 }, byActivity: { SPENDING: 2, NO_SPEND: 1 } });
    expect(arrange(rows, { ...base, page: 2 }).items.map((r) => r.id)).toEqual(['c']);
  });
  it('filters, and totals cover the whole filtered list, not the page', () => {
    const out = arrange(rows, { ...base, activity: 'SPENDING', limit: 1 });
    expect(out.total).toBe(2);
    expect(out.totals).toMatchObject({ spend: 100 });
  });
  it('does not sum totals across currencies', () => {
    const mixed = [...rows.slice(0, 1), buildRow(identity({ id: 'd', currency: 'EUR' }), [fact('2026-12-01')], { dates })];
    const out = arrange(mixed, base);
    expect(out.totals).toBeNull();
    expect(out.totalsNote).toMatch(/currency/);
  });
});
