import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../src/errors/app-error.js';
import { StorefrontService } from '../../../src/modules/storefront/storefront.service.js';
import type { FunnelRow, RawSession } from '../../../src/modules/storefront/storefront.model.js';

const storeId = '11111111-1111-4111-8111-111111111111';
const sessionId = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-03-10T10:00:00.000Z');

const frow = (over: Partial<FunnelRow>): FunnelRow => ({
  day: '2026-03-09', channel: 'DIRECT', provider: null, paid: false, sessions: 10, productViewSessions: 8, addToCartSessions: 4, cartViewSessions: 3,
  checkoutStartedSessions: 2, checkoutCompletedSessions: 1, purchaseSessions: 1, purchaseOrders: 1, ...over,
});
const rawSession = (over: Partial<RawSession> = {}): RawSession & { browserSessionId: string } => ({
  id: sessionId, browserSessionId: 'bsess-SECRET-1', startedAt: new Date('2026-03-09T10:00:00Z'), endedAt: new Date('2026-03-09T10:05:00Z'),
  eventCount: 6, pageViewCount: 3, productViewCount: 1, collectionViewCount: 0, searchCount: 0, addToCartCount: 1, cartViewCount: 0, checkoutProgressCount: 0,
  checkoutStartedAt: null, checkoutCompletedAt: null, orderId: null, orderLinkStatus: 'NONE',
  landingPageUrl: 'https://shop.example/products/tee?fbclid=SECRETCLICK&email=a@b.co', initialReferrerUrl: 'https://l.facebook.com/l.php?u=abc', dataQualityFlags: [],
  touches: [{
    ordinal: 1, eventAt: new Date('2026-03-09T10:00:00Z'), acquisitionChannel: 'PAID_SOCIAL', acquisitionProvider: 'META', acquisitionPaid: true, acquisitionBasis: 'CLICK_ID',
    landingPageUrl: 'https://shop.example/products/tee?fbclid=SECRETCLICK', referrerUrl: 'https://l.facebook.com/l.php?u=abc', utmSource: 'fb', utmMedium: 'cpc', utmCampaign: 'spring',
    metaClickId: 'SECRETCLICK', googleClickId: null, googleBraidedClickId: null, googleWebBraidedClickId: null, tiktokClickId: null,
    metaCampaignExternalId: 'c1', metaAdSetExternalId: 'as1', metaAdExternalId: 'ad1', tiktokCampaignExternalId: null, tiktokAdGroupExternalId: null, tiktokAdExternalId: null,
  }],
  ...over,
});
const adsOverview = { channels: [
  { provider: 'META', displayLabel: 'Meta', connected: true, providerReported: { spend: 100 }, shopify: { label: 'Shopify orders credited', state: 'KNOWN', orders: 3, revenue: 900 } },
  { provider: 'GOOGLE_ADS', displayLabel: 'Google Ads (Beta)', connected: false, providerReported: null, shopify: { label: 'Shopify orders credited', state: 'UNKNOWN', orders: null, revenue: null } },
] };
const repo = (over: Record<string, unknown> = {}) => ({
  storeSettings: vi.fn().mockResolvedValue({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }),
  funnelRows: vi.fn().mockResolvedValue([]),
  deviceFunnelRows: vi.fn().mockResolvedValue([]),
  visitStats: vi.fn().mockResolvedValue({ sessions: 0, onePage: 0, avgSeconds: null, avgPages: null }),
  utmCampaigns: vi.fn().mockResolvedValue({ taggedSessions: 0, campaigns: 0, items: [] }),
  orderLinkage: vi.fn().mockResolvedValue({ shopifyOrders: 0, ordersWithSession: 0 }),
  listSessions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
  getSession: vi.fn().mockResolvedValue(null),
  getTimeline: vi.fn().mockResolvedValue([]),
  attributionRows: vi.fn().mockResolvedValue([]),
  attributionCoverage: vi.fn().mockResolvedValue({ orders: 0, ordersWithEvidence: 0 }),
  attributionPaths: vi.fn().mockResolvedValue([]),
  ...over,
});
const make = (r = repo(), canSeePaths = async () => true) => {
  const ads = { overview: vi.fn().mockResolvedValue(adsOverview) };
  return { r, ads, s: new StorefrontService(r as never, ads as never, () => NOW, canSeePaths) };
};

describe('Storefront funnel read', () => {
  it('defaults to the last 30 days in the store timezone and reports device as not captured', async () => {
    const { s, r } = make();
    const res = await s.funnel(storeId, {});
    expect(res.range).toMatchObject({ from: '2026-02-09', to: '2026-03-10', days: 30, timezone: 'Africa/Cairo' });
    expect(res.byDevice.state).toBe('NOT_CAPTURED');
    expect(res.byDay).toHaveLength(30);
    expect(r.funnelRows).toHaveBeenCalledWith(storeId, expect.any(Date), expect.any(Date), 'Africa/Cairo');
  });

  it('splits the funnel by device, hides rates for few sessions, counts old sessions apart, and gives visits and the previous period', async () => {
    const stage = { productViewSessions: 60, addToCartSessions: 30, cartViewSessions: 20, checkoutStartedSessions: 10, checkoutCompletedSessions: 6, purchaseSessions: 5 };
    const r = repo({
      deviceFunnelRows: vi.fn().mockResolvedValue([
        { device: 'MOBILE', sessions: 100, ...stage },
        { device: 'DESKTOP', sessions: 5, ...stage },
        { device: null, sessions: 40, ...stage },
      ]),
      visitStats: vi.fn().mockResolvedValueOnce({ sessions: 200, onePage: 90, avgSeconds: 150, avgPages: 3.456 }).mockResolvedValueOnce({ sessions: 0, onePage: 0, avgSeconds: null, avgPages: null }),
      funnelRows: vi.fn().mockResolvedValueOnce([frow({})]).mockResolvedValueOnce([frow({ sessions: 20, purchaseSessions: 2 })]),
    });
    const res = await make(r).s.funnel(storeId, {});
    expect(res.byDevice).toMatchObject({ state: 'CAPTURED', notCaptured: 40 });
    if (res.byDevice.state !== 'CAPTURED') throw new Error('expected devices');
    expect(res.byDevice.items[0]).toMatchObject({ key: 'MOBILE', label: 'Mobile', sessions: 100, rates: { sessionToPurchase: 0.05 } });
    expect(res.byDevice.items[1]).toMatchObject({ key: 'DESKTOP', rates: { sessionToPurchase: null, viewToCart: null } });
    expect(res.visits).toMatchObject({ sessions: 200, onePageShare: 0.45, avgMinutesPerVisit: 2.5, avgPagesPerVisit: 3.46, previous: null });
    expect(res.totals.previous).toMatchObject({ sessions: 20, purchaseSessions: 2, rates: { sessionToPurchase: 0.1 } });
  });

  it('can end yesterday so today does not look like a drop-off', async () => {
    const res = await make().s.funnel(storeId, { days: 7, excludeToday: 'true' });
    expect(res.range).toMatchObject({ from: '2026-03-03', to: '2026-03-09', days: 7 });
  });

  it('builds totals, by-day and by-source from the rows and reconciles purchases to Shopify orders', async () => {
    const rows = [
      frow({ day: '2026-03-08', channel: 'PAID_SOCIAL', provider: 'META', paid: true, sessions: 20, purchaseSessions: 2, purchaseOrders: 2 }),
      frow({ day: '2026-03-09', channel: 'DIRECT', provider: null, paid: false }),
    ];
    const { s } = make(repo({ funnelRows: vi.fn().mockResolvedValue(rows), orderLinkage: vi.fn().mockResolvedValue({ shopifyOrders: 5, ordersWithSession: 3 }) }));
    const res = await s.funnel(storeId, { days: 3 });
    expect(res.totals.sessions).toBe(30);
    expect(res.byDay.find((d) => d.date === '2026-03-08')).toMatchObject({ sessions: 20, purchaseSessions: 2 });
    expect(res.bySource.map((g) => [g.label, g.sessions])).toEqual(expect.arrayContaining([['Meta ads', 20]]));
    expect(res.purchases).toMatchObject({ shopifyOrders: 5, ordersWithSession: 3, ordersWithoutSession: 2, funnelPurchases: 3, boundaryDifference: 0 });
    expect(res.purchases.explanation).toMatch(/Shopify orders without a linked session/);
  });

  it('rejects an inverted or half range and an unknown store', async () => {
    const { s } = make();
    await expect(s.funnel(storeId, { from: '2026-03-10', to: '2026-03-01' })).rejects.toMatchObject({ code: 'STOREFRONT_BAD_RANGE' });
    await expect(s.funnel(storeId, { from: '2026-03-10' })).rejects.toThrow();
    await expect(s.funnel(storeId, { days: 0 })).rejects.toThrow();
    await expect(make(repo({ storeSettings: vi.fn().mockResolvedValue(null) })).s.funnel(storeId, {})).rejects.toMatchObject({ code: 'STORE_NOT_FOUND' });
  });
});

describe('Storefront sessions read', () => {
  it('lists sessions without touches, tokens, click ids or full URLs', async () => {
    const { s, r } = make(repo({ listSessions: vi.fn().mockResolvedValue({ items: [rawSession()], total: 1 }) }));
    const res = await s.sessions(storeId, { channel: 'PAID_SOCIAL', limit: 10, purchased: 'false' });
    expect(r.listSessions).toHaveBeenCalledWith(storeId, expect.objectContaining({ channel: 'PAID_SOCIAL', limit: 10, purchased: false, page: 1 }));
    expect(res.pagination).toEqual({ page: 1, limit: 10, total: 1 });
    const text = JSON.stringify(res);
    expect(text).not.toContain('SECRETCLICK');
    expect(text).not.toContain('bsess-SECRET');
    expect(text).not.toContain('a@b.co');
    expect(text).not.toContain('fbclid');
    expect(res.items[0]).toMatchObject({ landingPath: '/products/tee', referrerHost: 'l.facebook.com', device: { state: 'NOT_CAPTURED' } });
    expect(res.items[0]).not.toHaveProperty('touches');
  });

  it('rejects an over-large page', async () => {
    await expect(make().s.sessions(storeId, { limit: 101 })).rejects.toThrow();
  });
});

describe('Storefront session detail', () => {
  it('returns touches and a masked timeline, and reads the timeline by the internal browser session', async () => {
    const timeline = [{ eventName: 'checkout_started', eventAt: new Date('2026-03-09T10:04:00Z'), pageUrl: 'https://shop.example/checkouts/cn/abcdef0123456789abcdef0123456789?token=T', productExternalId: null, collectionExternalId: null, quantity: null }];
    const { s, r } = make(repo({ getSession: vi.fn().mockResolvedValue(rawSession()), getTimeline: vi.fn().mockResolvedValue(timeline) }));
    const res = await s.session(storeId, sessionId);
    expect(r.getTimeline).toHaveBeenCalledWith(storeId, 'bsess-SECRET-1');
    expect(res.touches[0]).toMatchObject({ clickIdKinds: ['META'], adExternalId: 'ad1', source: { label: 'Meta ads' } });
    expect(res.timeline[0]!.path).toBe('/checkouts/cn/:id');
    const text = JSON.stringify(res);
    for (const secret of ['SECRETCLICK', 'bsess-SECRET', 'token=T', 'abcdef0123456789']) expect(text).not.toContain(secret);
  });

  it('is a 404 for an unknown session', async () => {
    await expect(make().s.session(storeId, sessionId)).rejects.toMatchObject({ statusCode: 404, code: 'STOREFRONT_SESSION_NOT_FOUND' });
  });
});

describe('Storefront attribution read', () => {
  const rows = [
    { channel: 'PAID_SOCIAL', provider: 'META', paid: true, state: 'ATTRIBUTED', orders: 6, revenue: 1200 },
    { channel: 'DIRECT', provider: null, paid: false, state: 'DIRECT_ONLY', orders: 2, revenue: 300 },
    { channel: null, provider: null, paid: null, state: 'NO_TOUCHES', orders: 1, revenue: 100 },
  ];
  const paths = [{ path: 'PAID_SOCIAL > DIRECT', orders: 3, revenue: 640.456 }];
  const full = () => repo({ attributionRows: vi.fn().mockResolvedValue(rows), attributionCoverage: vi.fn().mockResolvedValue({ orders: 12, ordersWithEvidence: 9 }), attributionPaths: vi.fn().mockResolvedValue(paths) });

  it('keeps first-party attribution and platform-reported numbers apart', async () => {
    const { s, ads } = make(full());
    const res = await s.attribution(storeId, { days: 7 });
    expect(res.firstParty).toMatchObject({ orders: 12, ordersWithEvidence: 9, coverage: 0.75, states: { attributed: 6, directOnly: 2, noTouches: 1, noEvidence: 3 } });
    expect(res.firstParty.sources).toEqual([expect.objectContaining({ label: 'Meta ads', orders: 6, revenue: 1200, share: 0.5 })]);
    expect(res.firstParty.paths).toEqual({ state: 'AVAILABLE', items: [{ path: 'PAID_SOCIAL > DIRECT', steps: ['PAID_SOCIAL', 'DIRECT'], orders: 3, revenue: 640.46 }] });
    expect(res.platformReported.channels.map((c) => c.displayLabel)).toEqual(['Meta', 'Google Ads (Beta)']);
    expect(res.platformReported.channels[0]).toMatchObject({ providerReported: { spend: 100 }, firstPartyCredited: { orders: 3 } });
    expect(ads.overview).toHaveBeenCalledWith(storeId, expect.objectContaining({ days: 7 }));
  });

  it('withholds touch paths on a plan without advanced attribution, and does not even read them', async () => {
    const { s, r } = make(full(), async () => false);
    const res = await s.attribution(storeId, {});
    expect(res.firstParty.paths).toEqual({ state: 'PLAN_REQUIRED', entitlement: 'ADVANCED_ATTRIBUTION', requiredPlan: 'PRO', items: null });
    expect(r.attributionPaths).not.toHaveBeenCalled();
    // The rest of the read is unchanged.
    expect(res.firstParty.orders).toBe(12);
  });

  it('shows no coverage when the period has no orders', async () => {
    const res = await make().s.attribution(storeId, {});
    expect(res.firstParty.coverage).toBeNull();
    expect(res.firstParty.sources).toEqual([]);
  });

  it('rejects a bad path limit and an inverted range', async () => {
    const { s } = make();
    await expect(s.attribution(storeId, { pathLimit: 0 })).rejects.toThrow();
    await expect(s.attribution(storeId, { from: '2026-03-10', to: '2026-03-01' })).rejects.toBeInstanceOf(AppError);
  });
});
