import { describe, expect, it } from 'vitest';

import { buildAttributionSources, buildFunnel, funnelRates, reconcilePurchases, safeHost, safePath, sourceOf, toSafeSession, toSafeTimeline, type FunnelRow, type RawSession, type RawTouch } from '../../../src/modules/storefront/storefront.model.js';

const row = (over: Partial<FunnelRow>): FunnelRow => ({ day: '2026-03-01', channel: 'PAID_SOCIAL', provider: 'META', paid: true, sessions: 0, productViewSessions: 0, addToCartSessions: 0, cartViewSessions: 0, checkoutStartedSessions: 0, checkoutCompletedSessions: 0, purchaseSessions: 0, purchaseOrders: 0, ...over });

describe('safePath and safeHost', () => {
  it('drops the query and fragment, where click ids and emails travel', () => {
    expect(safePath('https://shop.example/products/blue-tee?fbclid=ABC123&email=a@b.com#x')).toBe('/products/blue-tee');
    expect(safePath('/collections/all?utm_source=x')).toBe('/collections/all');
  });
  it('masks checkout and order tokens and long id-like segments', () => {
    expect(safePath('https://shop.example/checkouts/cn/Z2NwLWV1cm9wZS13ZXN0MTowMUhYWFhYWFhY/information')).toBe('/checkouts/cn/:id/:id');
    expect(safePath('https://shop.example/12345678/orders/abcdef0123456789abcdef0123456789')).toBe('/12345678/orders/:id');
    expect(safePath('https://shop.example/account/orders/1001')).toBe('/account/orders/:id');
    expect(safePath('https://shop.example/pages/0123456789abcdef0123')).toBe('/pages/:id');
  });
  it('is null for nothing', () => {
    expect(safePath(null)).toBeNull();
    expect(safePath('')).toBeNull();
    expect(safePath('http://[bad')).toBeNull();
  });
  it('keeps only a host for a referrer', () => {
    expect(safeHost('https://www.google.com/search?q=secret+name')).toBe('www.google.com');
    expect(safeHost('nonsense')).toBeNull();
    expect(safeHost(null)).toBeNull();
  });
});

describe('sources', () => {
  it('labels paid Google as Google Ads (Beta) and keeps organic Google apart', () => {
    expect(sourceOf('PAID_SEARCH', 'GOOGLE', true).label).toBe('Google Ads (Beta)');
    expect(sourceOf('ORGANIC_SEARCH', 'GOOGLE', false).label).toBe('Organic search (Google)');
    expect(sourceOf('PAID_SOCIAL', 'META', true).label).toBe('Meta ads');
    expect(sourceOf('PAID_SOCIAL', 'TIKTOK', true).label).toBe('TikTok ads');
    expect(sourceOf('DIRECT', null, null).label).toBe('Direct');
    expect(sourceOf(null, null, null)).toMatchObject({ label: 'Unknown', channel: null });
    expect(sourceOf('PAID_SEARCH', 'GOOGLE', true).key).not.toBe(sourceOf('ORGANIC_SEARCH', 'GOOGLE', false).key);
  });
});

describe('funnel', () => {
  it('rates are shares of the stage before and null on an empty stage, never 0', () => {
    expect(funnelRates({ sessions: 0, productViewSessions: 0, addToCartSessions: 0, cartViewSessions: 0, checkoutStartedSessions: 0, checkoutCompletedSessions: 0, purchaseSessions: 0 })).toEqual({ viewToCart: null, cartToCheckout: null, checkoutToPurchase: null, sessionToPurchase: null, checkoutDropOff: null });
    const r = funnelRates({ sessions: 100, productViewSessions: 50, addToCartSessions: 20, cartViewSessions: 15, checkoutStartedSessions: 10, checkoutCompletedSessions: 6, purchaseSessions: 5 });
    expect(r).toMatchObject({ viewToCart: 0.4, cartToCheckout: 0.5, checkoutToPurchase: 0.5, sessionToPurchase: 0.05, checkoutDropOff: 0.5 });
  });

  it('adds days and sources up to the same totals, and shows silent days as zeros', () => {
    const rows = [
      row({ day: '2026-03-01', sessions: 10, purchaseSessions: 1, purchaseOrders: 1 }),
      row({ day: '2026-03-03', sessions: 20, purchaseSessions: 2, purchaseOrders: 2 }),
      row({ day: '2026-03-03', channel: 'DIRECT', provider: null, paid: null, sessions: 30, purchaseSessions: 3, purchaseOrders: 3 }),
    ];
    const f = buildFunnel(rows, ['2026-03-01', '2026-03-02', '2026-03-03']);
    expect(f.totals).toMatchObject({ sessions: 60, purchaseSessions: 6 });
    expect(f.byDay.map((d) => [d.date, d.sessions])).toEqual([['2026-03-01', 10], ['2026-03-02', 0], ['2026-03-03', 50]]);
    expect(f.byDay[1]!.rates.sessionToPurchase).toBeNull();
    expect(f.bySource.map((s) => [s.label, s.sessions])).toEqual([['Direct', 30], ['Meta ads', 30]]);
    expect(f.bySource.reduce((s, g) => s + g.sessions, 0)).toBe(f.totals.sessions);
    expect(f.byDay.reduce((s, d) => s + d.sessions, 0)).toBe(f.totals.sessions);
  });
});

describe('purchase reconciliation', () => {
  it('splits Shopify orders into with and without a linked session and explains the rest', () => {
    const r = reconcilePurchases({ shopifyOrders: 10, ordersWithSession: 7, funnelPurchases: 7 });
    expect(r).toMatchObject({ ordersWithoutSession: 3, boundaryDifference: 0, coverage: 0.7 });
    expect(r.ordersWithSession + r.ordersWithoutSession).toBe(r.shopifyOrders);
    expect(r.explanation).toMatch(/without a linked session/);
    expect(reconcilePurchases({ shopifyOrders: 10, ordersWithSession: 7, funnelPurchases: 8 }).boundaryDifference).toBe(1);
    expect(reconcilePurchases({ shopifyOrders: 0, ordersWithSession: 0, funnelPurchases: 0 }).coverage).toBeNull();
  });
});

describe('sessions carry no personal data', () => {
  const touch: RawTouch = {
    ordinal: 1, eventAt: new Date('2026-03-01T10:00:00Z'), acquisitionChannel: 'PAID_SOCIAL', acquisitionProvider: 'META', acquisitionPaid: true, acquisitionBasis: 'CLICK_ID',
    landingPageUrl: 'https://shop.example/products/tee?fbclid=SECRETFB&email=jane@example.com', referrerUrl: 'https://l.facebook.com/l.php?u=private', utmSource: 'facebook', utmMedium: 'cpc', utmCampaign: 'spring',
    metaClickId: 'SECRETFB', googleClickId: null, googleBraidedClickId: null, googleWebBraidedClickId: 'SECRETGWB', tiktokClickId: null,
    metaCampaignExternalId: '111', metaAdSetExternalId: '222', metaAdExternalId: '333', tiktokCampaignExternalId: null, tiktokAdGroupExternalId: null, tiktokAdExternalId: null,
  };
  const session: RawSession = {
    id: 'a0000000-0000-4000-8000-000000000001', startedAt: new Date('2026-03-01T10:00:00Z'), endedAt: new Date('2026-03-01T10:05:30Z'), eventCount: 9, pageViewCount: 4, productViewCount: 2, collectionViewCount: 1, searchCount: 0, addToCartCount: 1, cartViewCount: 1,
    checkoutProgressCount: 2, checkoutStartedAt: new Date('2026-03-01T10:03:00Z'), checkoutCompletedAt: new Date('2026-03-01T10:05:00Z'), orderId: 'b0000000-0000-4000-8000-000000000002', orderLinkStatus: 'LINKED',
    landingPageUrl: touch.landingPageUrl, initialReferrerUrl: touch.referrerUrl, dataQualityFlags: [], touches: [touch],
  };

  it('returns a closed set of fields, with click ids reduced to their kind and URLs to paths', () => {
    const safe = toSafeSession(session);
    const text = JSON.stringify(safe);
    for (const secret of ['SECRETFB', 'SECRETGWB', 'jane@example.com', 'fbclid', 'private']) expect(text).not.toContain(secret);
    expect(safe).toMatchObject({ durationSeconds: 330, landingPath: '/products/tee', referrerHost: 'l.facebook.com', purchase: { linked: true }, device: { state: 'NOT_CAPTURED' } });
    expect(toSafeSession({ ...session, deviceClass: 'MOBILE' }).device).toEqual({ state: 'CAPTURED', class: 'MOBILE' });
    expect(safe.touches[0]).toMatchObject({ clickIdKinds: ['META', 'GOOGLE'], campaignExternalId: '111', adExternalId: '333', landingPath: '/products/tee' });
    expect(safe.source.label).toBe('Meta ads');
    expect(Object.keys(safe)).not.toEqual(expect.arrayContaining(['anonymousVisitorId', 'browserSessionId', 'shopifyCheckoutToken']));
  });

  it('does not show a purchase for a session whose order is not linked', () => {
    expect(toSafeSession({ ...session, orderLinkStatus: 'PENDING' }).purchase).toEqual({ linked: false, orderId: null });
    expect(toSafeSession({ ...session, orderId: null, orderLinkStatus: 'NONE', touches: [] }).source.label).toBe('Unknown');
  });

  it('reduces the timeline to paths', () => {
    const [e] = toSafeTimeline([{ eventName: 'PAGE_VIEW', eventAt: new Date('2026-03-01T10:00:00Z'), pageUrl: 'https://shop.example/checkouts/cn/ABCDEFGHIJKLMNOPQRSTUVWX/payment?token=1', productExternalId: null, collectionExternalId: null, quantity: null }]);
    expect(e).toMatchObject({ event: 'PAGE_VIEW', path: '/checkouts/cn/:id/:id' });
    expect(JSON.stringify(e)).not.toContain('token');
  });
});

describe('attribution sources', () => {
  it('groups attributed orders by source, leaves out no-touch orders, and shares are of all orders', () => {
    const sources = buildAttributionSources(
      [
        { channel: 'PAID_SOCIAL', provider: 'META', paid: true, state: 'ATTRIBUTED', orders: 6, revenue: 600.555 },
        { channel: 'PAID_SOCIAL', provider: 'META', paid: true, state: 'ATTRIBUTED', orders: 2, revenue: 100 },
        { channel: 'EMAIL', provider: null, paid: false, state: 'ATTRIBUTED', orders: 2, revenue: 80 },
        { channel: null, provider: null, paid: null, state: 'NO_TOUCHES', orders: 5, revenue: 500 },
      ],
      20,
    );
    expect(sources.map((s) => [s.label, s.orders, s.revenue, s.share])).toEqual([['Meta ads', 8, 700.56, 0.4], ['Email', 2, 80, 0.1]]);
  });
});
