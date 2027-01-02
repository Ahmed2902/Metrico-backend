import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../src/errors/app-error.js';
import { buildAdsBoard, type BoardPeriod, type BoardPlatformInput } from '../../../src/modules/ads/ads-board.js';
import { AdsBoardService, countFatiguedAds } from '../../../src/modules/ads/ads-board.service.js';
import type { AdFactRow } from '../../../src/modules/ads/ads.repository.js';
import { funnelOf } from '../../../src/modules/advertising/index.js';

const none = { orders: 0, units: 0, subtotal: 0, discounts: 0 };
const period = (over: Partial<BoardPeriod> = {}): BoardPeriod => ({ days: [], partial: false, landingPageViews: null, addToCart: null, frequency: null, aims: [], credited: none, ...over });
const oneDay = (date: string, spend: number, purchases: number | null, purchaseValue: number | null, over = {}) => ({ date, spend, impressions: 10_000, clicks: 200, purchases, purchaseValue, ...over });
const meta: BoardPlatformInput = {
  provider: 'META',
  current: period({ days: [oneDay('2026-03-03', 100, 4, 300), oneDay('2026-03-04', 100, null, null)], landingPageViews: 150, addToCart: 40, frequency: { weighted: 40_000, impressions: 20_000 }, credited: { orders: 2, units: 5, subtotal: 250, discounts: 10 } }),
  previous: period({ days: [oneDay('2026-03-01', 100, 2, 200)] }),
  fatiguedAds: 1,
};
const window = { from: '2026-03-03', to: '2026-03-04', previousFrom: '2026-03-01', previousTo: '2026-03-02', delivered: null };

describe('Ads board (AHM-319)', () => {
  it('works out one platform against the previous period, with percentages as percentages', () => {
    const { views, platforms } = buildAdsBoard({ ...window, platforms: [meta] });
    const v = views.meta!;
    expect(platforms).toEqual(['meta']);
    expect(v.roas).toMatchObject({ value: 1.5, previous: 2, goodWhen: 'up', state: 'MEASURED', sources: ['META'] });
    expect(v.tiles.costPerSale).toMatchObject({ value: 50, previous: 50 });
    expect(v.tiles.costPerClick.value).toBe(0.5);
    expect(v.tiles.cpm.value).toBe(10);
    expect(v.tiles.clickRate.value).toBe(2);
    expect(v.tiles.clickToPurchase.value).toBe(1);
    expect(v.tiles.orderValue.value).toBe(75);
    expect(v.drill.frequency.value).toBe(2);
    expect(v.drill.fatiguedAds.value).toBe(1);
    expect(v.drill.steps.map((s) => s.value.value)).toEqual([400, 150, 40, 4]);
    expect([v.drill.unitsPerOrder.value, v.drill.averagePrice.value, v.drill.averageDiscount.value]).toEqual([2.5, 50, 5]);
    expect(v.platforms).toHaveLength(1);
  });

  it('lines the series up by day and leaves a day without data empty, not 0', () => {
    const { series } = buildAdsBoard({ ...window, platforms: [meta] }).views.meta!.roas;
    expect(series!.current).toEqual([{ date: '2026-03-03', value: 3 }, { date: '2026-03-04', value: null }]);
    expect(series!.previous).toEqual([{ date: '2026-03-01', value: 2 }, { date: '2026-03-02', value: null }]);
  });

  it('a period that is not whole draws each day with what was read of it, and says why', () => {
    const stopped = { code: 'ADS_STOPPED', count: null, fixPath: '/app/integrations#meta-integration' };
    const view = buildAdsBoard({ ...window, platforms: [{ ...meta, current: { ...meta.current, partial: true, missing: [stopped] } }] }).views.meta!;
    expect(view.spend).toMatchObject({ value: null, knownValue: 200, missing: [stopped] });
    expect(view.spend.series!.current).toEqual([{ date: '2026-03-03', value: null, knownValue: 100 }, { date: '2026-03-04', value: null, knownValue: 100 }]);
    expect(view.roas.series!.current).toEqual([{ date: '2026-03-03', value: null, knownValue: 3 }, { date: '2026-03-04', value: null }]);
    expect(view.roas).toMatchObject({ value: null, knownValue: null });
    // The period before is whole.
    expect(view.spend.series!.previous[0]).toEqual({ date: '2026-03-01', value: 100 });
    expect(buildAdsBoard({ ...window, platforms: [meta] }).views.meta!.spend).not.toHaveProperty('missing');
  });

  it('a platform that ran without reporting value makes the All ROAS Unknown, not smaller', () => {
    const tiktok: BoardPlatformInput = { provider: 'TIKTOK', current: period({ days: [oneDay('2026-03-03', 100, 3, null)] }), previous: period(), fatiguedAds: null };
    const all = buildAdsBoard({ ...window, platforms: [tiktok, meta] }).views.all!;
    expect(all.roas).toMatchObject({ value: null, state: 'UNKNOWN' });
    expect(all.tiles.orderValue.value).toBeNull();
    expect(all.tiles.costPerSale.value).toBe(42.8571);
    expect(all.drill.steps[2]!.value.value).toBeNull();
    expect(all.platforms.map((p) => p.channel)).toEqual(['meta', 'tiktok']);
  });

  it('says what the money went to, in plain words and together where platforms name the same aim, with what 1,000 views cost', () => {
    const aims = (rows: Array<[string | null, number, number]>) => rows.map(([aim, spend, impressions]) => ({ aim, spend, impressions }));
    const withAims: BoardPlatformInput = { ...meta, current: { ...meta.current, aims: aims([['OUTCOME_SALES', 120, 10_000], ['OUTCOME_TRAFFIC', 80, 10_000], [null, 0, 5]]) }, previous: { ...meta.previous, aims: aims([['CONVERSIONS', 100, 10_000]]) } };
    const google: BoardPlatformInput = { provider: 'GOOGLE_ADS', current: period({ days: [oneDay('2026-03-03', 30, 1, 50)], aims: aims([['SHOPPING', 30, 0], ['OUTCOME_SALES', 5, 500], ['NEW_KIND', 1, 100]]) }), previous: period(), fatiguedAds: null };
    const { views } = buildAdsBoard({ ...window, platforms: [withAims, google] });
    expect(views.all!.drill.objectives.map((o) => [o.label, o.spend.value, o.spend.previous, o.cpm.value])).toEqual([['Sales', 125, 100, 11.9048], ['Visits to the store', 80, null, 8], ['Google Shopping', 30, null, null], ['New kind', 1, null, 10]]);
    expect(views.meta!.drill.objectives.map((o) => o.label)).toEqual(['Sales', 'Visits to the store']);
    // Days in another currency were left out: the spend is at least this, and its price per view is not known.
    const partly = buildAdsBoard({ ...window, platforms: [{ ...withAims, current: { ...withAims.current, partial: true } }] }).views.meta!;
    expect(partly.drill.objectives[0]!.spend).toMatchObject({ value: null, knownValue: 120, previous: 100 });
    expect(partly.drill.objectives[0]!.cpm.value).toBeNull();
  });

  it('a connected platform with no ads does not make the others Unknown, and its own view is Unknown', () => {
    const idle: BoardPlatformInput = { provider: 'TIKTOK', current: period(), previous: period(), fatiguedAds: null };
    const { views } = buildAdsBoard({ ...window, platforms: [meta, idle] });
    expect(views.all!.roas.value).toBe(1.5);
    expect(views.tiktok!.roas.value).toBeNull();
    expect(views.tiktok!.platforms[0]!.spend).toMatchObject({ value: null, knownValue: null });
  });

  it('days in another currency make the totals Unknown and keep the known spend as an "at least"', () => {
    const { views } = buildAdsBoard({ ...window, platforms: [{ ...meta, current: { ...meta.current, partial: true } }] });
    expect(views.meta!.roas).toMatchObject({ value: null, knownValue: null });
    expect(views.meta!.platforms[0]!.spend).toMatchObject({ value: null, knownValue: 200 });
  });

  it('ROAS on delivered orders exists only for All and with a courier; no evidence is Unknown', () => {
    expect(buildAdsBoard({ ...window, platforms: [meta] }).views.all!.roasDelivered).toBeNull();
    const { views } = buildAdsBoard({ ...window, platforms: [meta], delivered: { current: 100, previous: null } });
    expect(views.all!.roasDelivered).toMatchObject({ value: 0.5, previous: null, state: 'COURIER_CONFIRMED' });
    expect(views.meta!.roasDelivered).toBeNull();
    expect(buildAdsBoard({ ...window, platforms: [meta], delivered: { current: null, previous: null } }).views.all!.roasDelivered!.value).toBeNull();
  });
});

describe('fatigued ads', () => {
  const fact = (adId: string, over: Partial<AdFactRow>): AdFactRow => ({ accountId: 'a', adId, date: '2026-03-03', currency: 'USD', spend: 100, impressions: 5000, clicks: 100, conversions: 10, conversionValue: 500, frequency: 2, providerMetrics: null, ...over });
  it('counts ads the shared rule flags, and is Unknown when no ad reports a frequency', () => {
    const before = [fact('x', {}), fact('y', {})];
    const now = [fact('x', { frequency: 4, clicks: 50, conversions: 3, conversionValue: 100 }), fact('y', {})];
    expect(countFatiguedAds(now, before)).toBe(1);
    expect(countFatiguedAds([fact('x', { frequency: null })], [fact('x', { frequency: null })])).toBeNull();
    expect(countFatiguedAds([], [])).toBeNull();
  });
});

describe('funnel actions', () => {
  it('reads one name of an event Meta sends under several, never their sum', () => {
    const f = funnelOf({ actions: [{ action_type: 'add_to_cart', value: '40' }, { action_type: 'omni_add_to_cart', value: '40' }, { action_type: 'landing_page_view', value: '150' }, { action_type: 'omni_landing_page_view', value: '150' }] });
    expect(f).toMatchObject({ addToCart: 40, landingPageViews: 150 });
    expect(funnelOf({ actions: [{ action_type: 'add_to_cart', value: '7' }] })).toMatchObject({ addToCart: 7, landingPageViews: null });
  });
});

describe('AdsBoardService', () => {
  const repo = () => ({
    storeSettings: vi.fn().mockResolvedValue({ currencyCode: 'USD', ianaTimezone: 'America/New_York' }),
    dailyTrend: vi.fn().mockResolvedValue([]), adFacts: vi.fn().mockResolvedValue([]), creditedBaskets: vi.fn().mockResolvedValue([]),
    firstPartyResults: vi.fn(), deliveredByProvider: vi.fn(), campaignAims: vi.fn().mockResolvedValue([]), courierConnected: vi.fn().mockResolvedValue(false),
  });
  const service = (repository: ReturnType<typeof repo>, resolve: unknown, on = false, read: { channels: unknown[]; disconnectedAccounts?: unknown[] } = { channels: [] }) => new AdsBoardService(repository as never, { resolve } as never, () => new Date('2026-03-20T10:00:00.000Z'), { adChannels: vi.fn().mockResolvedValue({ channels: read.channels, disconnectedAccounts: read.disconnectedAccounts ?? [], timeZone: 'UTC' }) } as never, { isEnabled: vi.fn().mockResolvedValue(on) });
  const range = { from: '2026-03-11', to: '2026-03-20', days: 30 };

  it('says when no account is connected and when a channel must be chosen', async () => {
    expect(await service(repo(), vi.fn().mockResolvedValue({ accounts: [] })).board('s', range)).toMatchObject({ state: 'NO_AD_ACCOUNT', views: null });
    const blocked = vi.fn().mockRejectedValue(new AppError('Choose', 409, 'PLAN_CHANNEL_SELECTION_REQUIRED'));
    expect(await service(repo(), blocked).board('s', range)).toMatchObject({ state: 'BLOCKED', views: null });
  });

  it('compares with the same number of days before, reads Google at account level, and gives Unknown for accounts with no ads', async () => {
    const repository = repo();
    const res = await service(repository, vi.fn().mockResolvedValue({ accounts: [{ id: 'm', provider: 'META' }, { id: 'g', provider: 'GOOGLE_ADS' }] })).board('s', range);
    expect(res.comparison).toEqual({ from: '2026-03-01', to: '2026-03-10' });
    expect(repository.dailyTrend.mock.calls.map((c) => [c[0], c[1]])).toEqual([[['m'], 'AD'], [['g'], 'ACCOUNT']]);
    expect(res.platforms).toEqual(['meta', 'google']);
    expect(res.views!.all!.roas).toMatchObject({ value: null, state: 'UNKNOWN' });
    expect(repository.firstPartyResults).not.toHaveBeenCalled();
  });

  const row = (date: string, spend: number) => ({ date, currency: 'USD', spend, impressions: 1000, clicks: 10, conversions: 1, conversionValue: 50 });
  const at = (date: string) => new Date(`${date}T08:00:00.000Z`);
  const two = { accounts: [{ id: 'm', provider: 'META' }, { id: 't', provider: 'TIKTOK' }] };
  const withRows = () => {
    const repository = repo();
    repository.dailyTrend.mockImplementation((async (ids: string[]) => (ids[0] === 'm' ? [row('2026-03-05', 30), row('2026-03-12', 40)] : [row('2026-03-05', 5), row('2026-03-19', 7)])) as never);
    return repository;
  };

  it('does not count the days a stopped channel was not read for as days without spend, like Money', async () => {
    const channels = [{ provider: 'META', connected: true, readAt: at('2026-03-13') }, { provider: 'TIKTOK', connected: true, readAt: at('2026-03-20') }];
    const off = await service(withRows(), vi.fn().mockResolvedValue(two)).board('s', range);
    expect(off.views!.all!.spend.value).toBe(47);
    const res = await service(withRows(), vi.fn().mockResolvedValue(two), true, { channels }).board('s', range);
    // Meta stopped on 12 March: this period is Unknown with a known part. The period before ended earlier, so it stays.
    expect(res.views!.all!.spend).toMatchObject({ value: null, knownValue: 47, previous: 35 });
    expect(res.views!.tiktok!.spend).toMatchObject({ value: 7, previous: 5 });
    expect(res.views!.meta!.roas.value).toBeNull();
  });

  it('is Unknown for a connected channel that was never read, and unchanged by one that is a day late', async () => {
    const never = [{ provider: 'META', connected: true, readAt: null }, { provider: 'TIKTOK', connected: true, readAt: at('2026-03-19') }];
    const res = await service(withRows(), vi.fn().mockResolvedValue(two), true, { channels: never }).board('s', range);
    expect(res.views!.all!.spend).toMatchObject({ value: null, previous: null });
    expect(res.views!.tiktok!.spend.value).toBe(7);
  });

  it('keeps the spend a disconnected channel had, and leaves it out when it had none in either period', async () => {
    const channels = [{ provider: 'TIKTOK', connected: true, readAt: at('2026-03-20') }, { provider: 'META', connected: false, readAt: at('2026-03-13') }];
    const only = vi.fn().mockResolvedValue({ accounts: [{ id: 't', provider: 'TIKTOK' }] });
    const read = { channels, disconnectedAccounts: [{ id: 'm', provider: 'META' }] };
    const res = await service(withRows(), only, true, read).board('s', range);
    expect(res.platforms).toEqual(['meta', 'tiktok']);
    expect(res.views!.all!.spend).toMatchObject({ value: 47, previous: 35 });
    const quiet = withRows();
    quiet.dailyTrend.mockImplementation((async (ids: string[]) => (ids[0] === 'm' ? [] : [row('2026-03-19', 7)])) as never);
    expect((await service(quiet, only, true, read).board('s', range)).platforms).toEqual(['tiktok']);
  });
});
