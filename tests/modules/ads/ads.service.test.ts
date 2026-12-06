import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../src/errors/app-error.js';
import { AdsService, MIN_DELIVERY_SAMPLE } from '../../../src/modules/ads/ads.service.js';
import { adChannelOfAcquisition, providerLabel } from '../../../src/modules/ads/ads-labels.js';
import { buildMoneyStatement, type DayMoney } from '../../../src/modules/business-performance/index.js';

const storeId = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-03-20T10:00:00.000Z');

const repo = (over: Record<string, unknown> = {}) => ({
  storeSettings: vi.fn().mockResolvedValue({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }),
  firstPartyResults: vi.fn().mockResolvedValue({ rows: [], totalOrders: 0, ordersWithEvidence: 0 }),
  ordersByRegion: vi.fn().mockResolvedValue([]),
  courierConnected: vi.fn().mockResolvedValue(false),
  courierOutcomesByRegion: vi.fn().mockResolvedValue([]),
  ...over,
});
const spend = (days: Array<{ date: string; provider: 'META' | 'TIKTOK' | 'GOOGLE_ADS'; amount: number; unavailable?: number }>, connected = ['META', 'TIKTOK', 'GOOGLE_ADS'], blocked: string | null = null) => ({
  connectedProviders: connected,
  accountCount: connected.length,
  days: days.map((d) => ({ unavailable: 0, ...d })),
  blocked,
});
const evidence = (over: Record<string, unknown> = {}) => ({
  accounts: [
    { provider: 'META', currency: 'EGP', lastSyncedAt: new Date('2026-03-20T08:00:00.000Z') },
    { provider: 'GOOGLE_ADS', currency: 'EGP', lastSyncedAt: new Date('2026-03-10T08:00:00.000Z') },
  ],
  providerEvidence: [
    { provider: 'META', currency: 'EGP', current: { impressions: 1000, clicks: 50, ctr: 0.05, cpc: 4, providerConversions: 5, providerConversionValue: 1500, providerRoas: 7.5 } },
  ],
  dataQuality: { items: [{ provider: 'META', code: 'X' }, { provider: 'TIKTOK', code: 'Y' }] },
  ...over,
});
const build = (parts: { repository?: ReturnType<typeof repo>; spendRead?: ReturnType<typeof spend>; read?: unknown; entities?: unknown }) => {
  const advertising = {
    dailySpend: vi.fn().mockResolvedValue(parts.spendRead ?? spend([])),
    read: vi.fn().mockResolvedValue(parts.read ?? evidence()),
  };
  const entities = parts.entities ?? { list: vi.fn() };
  return { service: new AdsService(( parts.repository ?? repo()) as never, advertising as never, entities as never, { resolve: vi.fn() } as never, () => NOW), advertising, entities: entities as { list: ReturnType<typeof vi.fn> } };
};
const range = { from: '2026-03-01', to: '2026-03-03', days: 30 };

/** The Money screen's ad-spend line for the same days, built by the same statement builder. */
function moneyAdSpend(days: Array<{ date: string; provider: 'META' | 'TIKTOK' | 'GOOGLE_ADS'; amount: number; unavailable?: number }>, connected: string[]) {
  const dayRows: DayMoney[] = ['2026-03-01', '2026-03-02', '2026-03-03'].map((date) => ({
    date,
    adSpend: days.filter((d) => d.date === date).map((d) => ({ provider: d.provider, amount: d.amount, unavailable: d.unavailable ?? 0 })),
    fixed: 0, oneOff: 0, returnLoss: 0, returnLossPending: 0, fixedUnavailable: 0, oneOffUnavailable: 0, returnLossUnknown: 0,
  }));
  return buildMoneyStatement({ from: '2026-03-01', to: '2026-03-03', groupBy: 'month', orders: [], days: dayRows, noAdChannels: connected.length === 0 }).total.adSpend;
}

describe('Ads overview (AHM-194)', () => {
  const days = [
    { date: '2026-03-01', provider: 'META' as const, amount: 100.1 },
    { date: '2026-03-02', provider: 'META' as const, amount: 50.25 },
    { date: '2026-03-02', provider: 'TIKTOK' as const, amount: 40 },
    { date: '2026-03-03', provider: 'GOOGLE_ADS' as const, amount: 10 },
  ];

  it('shows each channel spend and the total exactly as the Money ad-spend line', async () => {
    const { service } = build({ spendRead: spend(days) });
    const res = await service.overview(storeId, range);
    const money = moneyAdSpend(days, ['META', 'TIKTOK', 'GOOGLE_ADS']);
    expect(res.spend).toMatchObject({ amount: money.amount, knownAmount: money.knownAmount, state: money.state, matchesMoneyLine: true });
    for (const channel of res.channels) {
      expect(channel.spend.amount).toBe(money.byChannel[channel.provider].amount);
      expect(channel.spend.state).toBe(money.byChannel[channel.provider].state);
    }
    expect(res.channels.map((c) => c.provider)).toEqual(['META', 'TIKTOK', 'GOOGLE_ADS']);
    expect(res.state).toBe('OK');
  });

  it('labels Google Ads as Beta everywhere', async () => {
    const { service } = build({ spendRead: spend(days) });
    const res = await service.overview(storeId, range);
    const google = res.channels.find((c) => c.provider === 'GOOGLE_ADS')!;
    expect(google).toMatchObject({ label: 'Google Ads', displayLabel: 'Google Ads (Beta)', beta: true });
    expect(res.labels.googleAds).toBe('Google Ads (Beta)');
    expect(res.channels.find((c) => c.provider === 'META')).toMatchObject({ displayLabel: 'Meta', beta: false });
    expect(providerLabel('GOOGLE_ADS').displayLabel).toBe('Google Ads (Beta)');
  });

  it('keeps what the platform reports apart from the Shopify orders the pixel credits', async () => {
    const repository = repo({
      firstPartyResults: vi.fn().mockResolvedValue({ rows: [{ provider: 'META', orders: 3, revenue: 900 }, { provider: 'INSTAGRAM', orders: 1, revenue: 100 }, { provider: 'GOOGLE', orders: 2, revenue: 400 }], totalOrders: 10, ordersWithEvidence: 8 }),
    });
    const { service } = build({ repository, spendRead: spend(days) });
    const res = await service.overview(storeId, range);
    const meta = res.channels.find((c) => c.provider === 'META')!;
    expect(meta.providerReported).toMatchObject({ clicks: 50, purchases: 5, purchaseValue: 1500, roas: 7.5 });
    // Instagram traffic is Meta's ad channel.
    expect(meta.shopify).toMatchObject({ state: 'PARTIAL', orders: 4, revenue: 1000 });
    expect(meta.shopify.roas).toBeCloseTo(1000 / 150.35, 3);
    expect(meta.providerReported.label).not.toBe(meta.shopify.label);
    expect(res.firstParty).toMatchObject({ orders: 10, ordersWithEvidence: 8, coverage: 0.8 });
    // TikTok has no provider rows: unknown, not zero.
    expect(res.channels.find((c) => c.provider === 'TIKTOK')!.providerReported).toMatchObject({ clicks: null, purchases: null, purchaseValue: null });
  });

  it('says Unknown, not zero, when no order has attribution evidence', async () => {
    const { service } = build({ spendRead: spend(days) });
    const res = await service.overview(storeId, range);
    for (const channel of res.channels) {
      expect(channel.shopify).toMatchObject({ state: 'UNKNOWN', orders: null, revenue: null, roas: null });
    }
  });

  it('reports freshness and the currency handling per platform', async () => {
    const { service } = build({ spendRead: spend(days) });
    const res = await service.overview(storeId, range);
    const byProvider = Object.fromEntries(res.channels.map((c) => [c.provider, c]));
    expect(byProvider.META!.dataQuality.freshness).toMatchObject({ state: 'FRESH', staleAfterHours: 48 });
    expect(byProvider.GOOGLE_ADS!.dataQuality.freshness.state).toBe('STALE');
    expect(byProvider.TIKTOK!.dataQuality.freshness).toMatchObject({ state: 'NO_DATA', latestSyncedAt: null });
    expect(byProvider.META!.dataQuality.fx).toMatchObject({ state: 'SAME_CURRENCY', storeCurrency: 'EGP' });
    expect(byProvider.TIKTOK!.dataQuality.fx.state).toBe('NO_ACCOUNT');
    expect(byProvider.META!.dataQuality.items).toEqual([{ provider: 'META', code: 'X' }]);
  });

  it('flags a platform whose spend is in another currency as not converted', async () => {
    const read = evidence({ accounts: [{ provider: 'META', currency: 'USD', lastSyncedAt: NOW }] });
    const { service } = build({ spendRead: spend([{ date: '2026-03-01', provider: 'META', amount: 0, unavailable: 1 }], ['META']), read });
    const res = await service.overview(storeId, range);
    const meta = res.channels.find((c) => c.provider === 'META')!;
    expect(meta.dataQuality.fx).toMatchObject({ state: 'NOT_CONVERTED', accountCurrencies: ['USD'] });
    // The spend that could not be converted is not summed in: the channel is not shown as a clean amount.
    expect(meta.spend.state).not.toBe('KNOWN');
  });

  it('is NO_AD_ACCOUNT with unknown channel spend when nothing is connected', async () => {
    const { service } = build({ spendRead: spend([], []), read: evidence({ accounts: [], providerEvidence: [], dataQuality: { items: [] } }) });
    const res = await service.overview(storeId, range);
    expect(res.state).toBe('NO_AD_ACCOUNT');
    for (const channel of res.channels) expect(channel).toMatchObject({ connected: false, spend: { state: 'UNKNOWN' } });
  });

  it('makes spend Unknown for every channel when the plan needs a channel choice first', async () => {
    const { service, advertising } = build({ spendRead: spend([], [], 'PLAN_AD_CHANNEL_LIMIT') });
    const res = await service.overview(storeId, range);
    expect(res.state).toBe('BLOCKED');
    expect(res.blocked).toBe('PLAN_AD_CHANNEL_LIMIT');
    expect(res.spend.amount).toBeNull();
    expect(advertising.read).not.toHaveBeenCalled();
  });

  it('survives the evidence read being refused and rethrows anything else', async () => {
    const refused = build({ spendRead: spend(days) });
    refused.advertising.read.mockRejectedValueOnce(new AppError('no', 403, 'PLAN_AD_CHANNEL_LIMIT'));
    const res = await refused.service.overview(storeId, range);
    expect(res.channels[0]!.providerReported.clicks).toBeNull();
    const broken = build({ spendRead: spend(days) });
    broken.advertising.read.mockRejectedValueOnce(new Error('db down'));
    await expect(broken.service.overview(storeId, range)).rejects.toThrow('db down');
  });

  it('404s for an unknown store and requires from and to together', async () => {
    const { service } = build({ repository: repo({ storeSettings: vi.fn().mockResolvedValue(null) }) });
    await expect(service.overview(storeId, range)).rejects.toMatchObject({ statusCode: 404, code: 'STORE_NOT_FOUND' });
    const ok = build({});
    await expect(ok.service.overview(storeId, { from: '2026-03-01', days: 30 } as never)).rejects.toThrow();
  });

  it('maps acquisition providers onto ad channels', () => {
    expect(adChannelOfAcquisition('META')).toBe('META');
    expect(adChannelOfAcquisition('INSTAGRAM')).toBe('META');
    expect(adChannelOfAcquisition('GOOGLE')).toBe('GOOGLE_ADS');
    expect(adChannelOfAcquisition('TIKTOK')).toBe('TIKTOK');
    expect(adChannelOfAcquisition('EMAIL')).toBeNull();
    expect(adChannelOfAcquisition(null)).toBeNull();
  });
});

describe('Ads campaigns and ads (AHM-194)', () => {
  const item = (provider: string) => ({ entity: { id: 'e1', account: { provider } }, metrics: {} });

  it('adds the display label to every item, Google as Beta', async () => {
    const list = vi.fn().mockResolvedValue({ items: [item('GOOGLE_ADS'), item('META')], page: 1, limit: 25, total: 2 });
    const { service } = build({ entities: { list } });
    const res = await service.entityList(storeId, 'CAMPAIGN', { provider: 'ALL', days: 30, page: 1, limit: 25 });
    expect(res.items.map((i) => i.channel.displayLabel)).toEqual(['Google Ads (Beta)', 'Meta']);
    expect(list).toHaveBeenCalledWith(storeId, 'CAMPAIGN', expect.objectContaining({ provider: 'ALL', page: 1, limit: 25 }), NOW);
  });

  it('reads one item by id and 404s when it is not in the store or plan scope', async () => {
    const list = vi.fn().mockResolvedValueOnce({ items: [item('META')], page: 1, limit: 1, total: 1 }).mockResolvedValueOnce({ items: [], page: 1, limit: 1, total: 0 });
    const { service } = build({ entities: { list } });
    const found = await service.entityList(storeId, 'AD', { provider: 'ALL', days: 30, page: 3, limit: 50 }, 'ad-1');
    expect(found.items).toHaveLength(1);
    expect(list).toHaveBeenCalledWith(storeId, 'AD', expect.objectContaining({ entityId: 'ad-1', page: 1, limit: 1 }), NOW);
    await expect(service.entityList(storeId, 'AD', { provider: 'ALL', days: 30, page: 1, limit: 25 }, 'missing')).rejects.toMatchObject({ statusCode: 404, code: 'ADS_ENTITY_NOT_FOUND' });
  });
});

describe('Ads regions (AHM-194)', () => {
  const orders = [
    { regionKey: 'EG-C', orders: 6, revenue: 1200 },
    { regionKey: 'EG-ALX', orders: 3, revenue: 450.555 },
    { regionKey: null, orders: 2, revenue: 100 },
    { regionKey: 'EG-NOPE', orders: 1, revenue: 10 },
  ];

  it('without a courier shows orders and value, Unknown spend, and "Connect a courier"', async () => {
    const { service } = build({ repository: repo({ ordersByRegion: vi.fn().mockResolvedValue(orders) }) });
    const res = await service.regions(storeId, range);
    expect(res.courier).toEqual({ connected: false, mode: 'NO_COURIER' });
    expect(res.orders).toBe(12);
    expect(res.regions[0]).toMatchObject({ regionKey: 'EG-C', orders: 6, orderValue: 1200, revenueBasis: 'ASSUMED_AT_ORDER_CREATION', delivery: { state: 'NEEDS_COURIER', message: 'Connect a courier to see this.' } });
    expect(res.regions[0]!.spend).toMatchObject({ state: 'UNKNOWN', amount: null });
    expect(res.spend.state).toBe('UNKNOWN');
    // No region and an unrecognised key both land in the unknown row, never guessed into a governorate.
    expect(res.unknownRegion).toMatchObject({ regionKey: null, orders: 3, orderValue: 110 });
    expect(res.regions.map((r) => r.regionKey)).not.toContain('EG-NOPE');
  });

  it('with a courier shows outcomes, and withholds rates below the sample floor', async () => {
    const outcomes = [
      { regionKey: 'EG-C', shipments: 20, delivered: 14, returned: 4, failed: 2 },
      { regionKey: 'EG-ALX', shipments: 5, delivered: 3, returned: 1, failed: 0 },
    ];
    const { service } = build({ repository: repo({ ordersByRegion: vi.fn().mockResolvedValue(orders), courierConnected: vi.fn().mockResolvedValue(true), courierOutcomesByRegion: vi.fn().mockResolvedValue(outcomes) }) });
    const res = await service.regions(storeId, range);
    const cairo = res.regions.find((r) => r.regionKey === 'EG-C')!;
    expect(cairo.delivery).toMatchObject({ state: 'COURIER', finished: 20, deliveryRate: 0.7, returnRate: 0.2, failedRate: 0.1, lowSample: false });
    const alex = res.regions.find((r) => r.regionKey === 'EG-ALX')!;
    expect(alex.delivery).toMatchObject({ state: 'COURIER', finished: 4, delivered: 3, deliveryRate: null, returnRate: null, failedRate: null, lowSample: true });
    expect(4).toBeLessThan(MIN_DELIVERY_SAMPLE);
    expect(res.courier.mode).toBe('COURIER_CONNECTED');
    // The order counts are the same in both modes.
    const without = await build({ repository: repo({ ordersByRegion: vi.fn().mockResolvedValue(orders) }) }).service.regions(storeId, range);
    expect(res.regions.map((r) => [r.regionKey, r.orders, r.orderValue])).toEqual(without.regions.map((r) => [r.regionKey, r.orders, r.orderValue]));
  });

  it('never returns an address, name, phone or email', async () => {
    const { service } = build({ repository: repo({ ordersByRegion: vi.fn().mockResolvedValue(orders) }) });
    const keys: string[] = [];
    JSON.stringify(await service.regions(storeId, range), (key, value) => (keys.push(key), value));
    expect(keys.filter((k) => /address|phone|email|customer|name$/i.test(k) && !['name', 'nameAr'].includes(k))).toEqual([]);
  });
});
