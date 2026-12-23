import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { StorefrontMcpToolExecutor } from '../../../src/modules/mcp/tools/storefront-mcp-tools.js';
import { StorefrontRepository } from '../../../src/modules/storefront/storefront.repository.js';
import { StorefrontService } from '../../../src/modules/storefront/storefront.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const at = (iso: string) => new Date(iso);
const NOW = at('2026-03-10T10:00:00.000Z');
const SECRET_CLICK = 'fbclid-SECRET-click-id-123';
const SECRET_VISITOR = 'visitor-SECRET-anon-456';
const SECRET_TOKEN = 'checkout-token-SECRET-789';
const SECRET_BROWSER = 'browser-session-SECRET-000';
const SECRET_EMAIL = 'someone@example.com';

const ads = { overview: vi.fn().mockResolvedValue({ channels: [{ provider: 'META', displayLabel: 'Meta', connected: true, providerReported: { purchases: 99 }, shopify: { label: 'Shopify orders credited', state: 'KNOWN', orders: 1, revenue: 500 } }] }) };
const service = (canSeePaths = true) => new StorefrontService(new StorefrontRepository(), ads as never, () => NOW, async () => canSeePaths);

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Storefront', myshopifyDomain: `sf-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const order = (name: string, iso: string, total: number, extra: Record<string, unknown> = {}) =>
    prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name, shopifyCreatedAt: at(iso), currencyCode: 'EGP', currentTotalAmount: total, ...extra } });
  const evidence = (orderId: string, over: Record<string, unknown> = {}) =>
    prisma.orderAttributionEvidence.create({
      data: {
        storeId: store.id, orderId, version: 1, model: 'LAST_NON_DIRECT', modelVersion: 1, lookbackDays: 7, reason: 'INITIAL', orderPlacedAt: at('2026-03-08T12:00:00.000Z'),
        state: 'ATTRIBUTED', channel: 'PAID_SOCIAL', provider: 'META', paid: true, touchCount: 1, touches: [], inputHash: randomUUID().replace(/-/g, '').padEnd(64, '0'), ...over,
      } as never,
    });
  const session = (startedAt: string, over: Record<string, unknown> = {}, touch: Record<string, unknown> | null = null) =>
    prisma.storefrontSession.create({
      data: {
        storeId: store.id, browserSessionId: `${SECRET_BROWSER}-${randomUUID()}`, anonymousVisitorId: SECRET_VISITOR, startedAt: at(startedAt), endedAt: new Date(at(startedAt).getTime() + 300_000), lastSourceReceivedAt: at(startedAt),
        eventCount: 5, productViewCount: 1, retentionExpiresAt: at('2027-03-01T00:00:00.000Z'),
        landingPageUrl: `https://shop.example/products/tee?fbclid=${SECRET_CLICK}&email=${SECRET_EMAIL}`, initialReferrerUrl: 'https://l.facebook.com/l.php?u=1',
        ...(touch ? { touches: { create: { ordinal: 1, eventAt: at(startedAt), source: 'DIRECT', landingPageUrl: `https://shop.example/?fbclid=${SECRET_CLICK}`, ...touch } } } : {}),
        ...over,
      } as never,
    });
  const event = (browserSessionId: string, iso: string, name: string, pageUrl: string) =>
    prisma.storefrontEvent.create({ data: { storeId: store.id, eventId: randomUUID(), eventName: name, eventAt: at(iso), sessionId: browserSessionId, anonymousVisitorId: SECRET_VISITOR, consentState: 'GRANTED', pageUrl, shopifyCheckoutToken: SECRET_TOKEN, metaClickId: SECRET_CLICK, retentionExpiresAt: at('2027-03-01T00:00:00.000Z') } as never });
  return { storeId: store.id, order, evidence, session, event };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.storefrontEvent.deleteMany({ where: { storeId } });
    await prisma.storefrontSession.deleteMany({ where: { storeId } });
    await prisma.orderAttributionEvidence.deleteMany({ where: { storeId } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('Storefront funnel, sessions and attribution with a real database (AHM-236)', () => {
  /**
   * Two genuine Shopify orders in the period (O1 linked to a pixel session, O2 with no session), one cancelled order and one test
   * order that must not count. Three sessions: a Meta visit that purchased, a direct visit that only viewed a product, and a Google
   * visit that started checkout and left.
   */
  async function fixture() {
    const s = await setup();
    const o1 = await s.order('#1', '2026-03-08T09:30:00.000Z', 500);
    const o2 = await s.order('#2', '2026-03-09T09:00:00.000Z', 300);
    await s.order('#3', '2026-03-09T10:00:00.000Z', 999, { cancelledAt: at('2026-03-09T11:00:00.000Z') });
    await s.order('#4', '2026-03-09T10:30:00.000Z', 999, { isTest: true });
    const meta = await s.session(
      '2026-03-08T09:00:00.000Z',
      { addToCartCount: 1, checkoutProgressCount: 2, checkoutStartedAt: at('2026-03-08T09:10:00.000Z'), checkoutCompletedAt: at('2026-03-08T09:20:00.000Z'), orderId: o1.id, orderLinkStatus: 'LINKED', shopifyCheckoutToken: SECRET_TOKEN },
      { source: 'META', acquisitionChannel: 'PAID_SOCIAL', acquisitionProvider: 'META', acquisitionPaid: true, acquisitionBasis: 'CLICK_ID', metaClickId: SECRET_CLICK, metaAdExternalId: 'ad-1', utmSource: 'fb' },
    );
    await s.session('2026-03-08T14:00:00.000Z', {}, { source: 'DIRECT', acquisitionChannel: 'DIRECT', acquisitionPaid: false });
    const google = await s.session(
      '2026-03-09T12:00:00.000Z',
      { addToCartCount: 1, checkoutStartedAt: at('2026-03-09T12:05:00.000Z') },
      { source: 'GOOGLE', acquisitionChannel: 'PAID_SEARCH', acquisitionProvider: 'GOOGLE', acquisitionPaid: true, acquisitionBasis: 'CLICK_ID', googleClickId: SECRET_CLICK },
    );
    await s.evidence(o1.id, {
      touchCount: 2,
      touches: [
        { sessionId: meta.id, ordinal: 1, eventAt: '2026-03-07T09:00:00.000Z', channel: 'DIRECT', provider: null, paid: false },
        { sessionId: meta.id, ordinal: 1, eventAt: '2026-03-08T09:00:00.000Z', channel: 'PAID_SOCIAL', provider: 'META', paid: true },
      ],
      winningIndex: 1,
    });
    await s.evidence(o2.id, { state: 'DIRECT_ONLY', channel: 'DIRECT', provider: null, paid: false, touchCount: 1, touches: [{ sessionId: google.id, ordinal: 1, eventAt: '2026-03-09T08:00:00.000Z', channel: 'DIRECT', provider: null, paid: false }], winningIndex: 0 });
    return { ...s, meta, google };
  }

  it('builds the funnel by day and source and reconciles its purchases to the Shopify orders (test and cancelled orders excluded)', async () => {
    const s = await fixture();
    const res = await service().funnel(s.storeId, { from: '2026-03-01', to: '2026-03-10' });
    expect(res.totals).toMatchObject({ sessions: 3, productViewSessions: 3, addToCartSessions: 2, checkoutStartedSessions: 2, checkoutCompletedSessions: 1, purchaseSessions: 1 });
    expect(res.byDay.find((d) => d.date === '2026-03-08')).toMatchObject({ sessions: 2, purchaseSessions: 1 });
    expect(res.byDay.find((d) => d.date === '2026-03-09')).toMatchObject({ sessions: 1, checkoutStartedSessions: 1, purchaseSessions: 0 });
    const labels = Object.fromEntries(res.bySource.map((g) => [g.label, g.sessions]));
    expect(labels).toEqual({ 'Meta ads': 1, Direct: 1, 'Google Ads (Beta)': 1 });
    // Funnel purchases (1) + a Shopify order the pixel never saw (1) = the 2 genuine Shopify orders.
    expect(res.purchases).toMatchObject({ shopifyOrders: 2, ordersWithSession: 1, ordersWithoutSession: 1, funnelPurchases: 1, boundaryDifference: 0, coverage: 0.5 });
    expect(res.byDevice.state).toBe('NOT_CAPTURED');
  });

  it('lists sessions with filters and returns no visitor id, token, click id, email or query string', async () => {
    const s = await fixture();
    const all = await service().sessions(s.storeId, { from: '2026-03-01', to: '2026-03-10' });
    expect(all.pagination.total).toBe(3);
    const text = JSON.stringify(all);
    for (const secret of [SECRET_CLICK, SECRET_VISITOR, SECRET_TOKEN, SECRET_BROWSER, SECRET_EMAIL, 'fbclid']) expect(text).not.toContain(secret);
    expect(all.items.every((i) => i.landingPath === '/products/tee')).toBe(true);

    const purchased = await service().sessions(s.storeId, { from: '2026-03-01', to: '2026-03-10', purchased: 'true' });
    expect(purchased.items.map((i) => i.id)).toEqual([s.meta.id]);
    expect(purchased.items[0]!.purchase.linked).toBe(true);
    const paidSearch = await service().sessions(s.storeId, { from: '2026-03-01', to: '2026-03-10', channel: 'PAID_SEARCH' });
    expect(paidSearch.items.map((i) => i.id)).toEqual([s.google.id]);
    const abandoned = await service().sessions(s.storeId, { from: '2026-03-01', to: '2026-03-10', checkoutCompleted: 'false' });
    expect(abandoned.pagination.total).toBe(2);
    const page = await service().sessions(s.storeId, { from: '2026-03-01', to: '2026-03-10', limit: 2, page: 2 });
    expect(page.items).toHaveLength(1);
  });

  it('returns one session with its touches and a masked timeline, and nothing for another store', async () => {
    const s = await fixture();
    await s.event(s.meta.browserSessionId, '2026-03-08T09:01:00.000Z', 'PRODUCT_VIEW', `https://shop.example/products/tee?fbclid=${SECRET_CLICK}`);
    await s.event(s.meta.browserSessionId, '2026-03-08T09:10:00.000Z', 'BEGIN_CHECKOUT', `https://shop.example/checkouts/cn/abcdef0123456789abcdef0123456789/information?token=${SECRET_TOKEN}`);
    const res = await service().session(s.storeId, s.meta.id);
    expect(res.touches[0]).toMatchObject({ source: { label: 'Meta ads' }, clickIdKinds: ['META'], adExternalId: 'ad-1' });
    expect(res.timeline.map((e) => e.event)).toEqual(['PRODUCT_VIEW', 'BEGIN_CHECKOUT']);
    expect(res.timeline.map((e) => e.path)).toEqual(['/products/tee', '/checkouts/cn/:id/:id']);
    const text = JSON.stringify(res);
    for (const secret of [SECRET_CLICK, SECRET_VISITOR, SECRET_TOKEN, SECRET_BROWSER, 'abcdef0123456789']) expect(text).not.toContain(secret);

    const other = await setup();
    await expect(service().session(other.storeId, s.meta.id)).rejects.toMatchObject({ code: 'STOREFRONT_SESSION_NOT_FOUND' });
  });

  it('reports orders by first-party source and path from the evidence, with coverage, kept apart from platform numbers', async () => {
    const s = await fixture();
    // An order with no evidence at all lowers coverage.
    await s.order('#5', '2026-03-09T13:00:00.000Z', 100);
    const res = await service().attribution(s.storeId, { from: '2026-03-01', to: '2026-03-10' });
    expect(res.firstParty).toMatchObject({ orders: 3, ordersWithEvidence: 2, coverage: 0.6667, states: { attributed: 1, directOnly: 1, noTouches: 0, noEvidence: 1 } });
    expect(res.firstParty.sources).toEqual([expect.objectContaining({ label: 'Meta ads', orders: 1, revenue: 500 })]);
    expect(res.firstParty.paths).toMatchObject({ state: 'AVAILABLE' });
    expect(res.firstParty.paths.items).toEqual([
      { path: 'DIRECT', steps: ['DIRECT'], orders: 1, revenue: 300 },
      { path: 'DIRECT > META ads', steps: ['DIRECT', 'META ads'], orders: 1, revenue: 500 },
    ]);
    expect(res.platformReported.channels[0]).toMatchObject({ displayLabel: 'Meta', providerReported: { purchases: 99 } });
    expect(JSON.stringify(res)).not.toContain(SECRET_CLICK);
  });

  it('keeps paths back on a plan without advanced attribution', async () => {
    const s = await fixture();
    const res = await service(false).attribution(s.storeId, { from: '2026-03-01', to: '2026-03-10' });
    expect(res.firstParty.paths).toMatchObject({ state: 'PLAN_REQUIRED', items: null });
    expect(res.firstParty.sources).toHaveLength(1);
  });

  it('returns identical numbers through the REST read and the MCP tool', async () => {
    const s = await fixture();
    const svc = service();
    const mcp = new StorefrontMcpToolExecutor(svc);
    expect(await mcp.call(s.storeId, 'metrico_get_tracking', { view: 'funnel', from: '2026-03-01', to: '2026-03-10' })).toEqual(await svc.funnel(s.storeId, { from: '2026-03-01', to: '2026-03-10' }));
    expect(await mcp.call(s.storeId, 'metrico_get_tracking', { view: 'sessions', from: '2026-03-01', to: '2026-03-10', purchased: true })).toEqual(await svc.sessions(s.storeId, { from: '2026-03-01', to: '2026-03-10', purchased: 'true' }));
    expect(await mcp.call(s.storeId, 'metrico_get_tracking', { view: 'session', id: s.meta.id })).toEqual(await svc.session(s.storeId, s.meta.id));
  });

  it('is empty, not zero-filled with invented numbers, for a store with no pixel data', async () => {
    const s = await setup();
    const res = await service().funnel(s.storeId, { from: '2026-03-01', to: '2026-03-10' });
    expect(res.totals.sessions).toBe(0);
    expect(res.totals.rates.sessionToPurchase).toBeNull();
    expect(res.purchases).toMatchObject({ shopifyOrders: 0, coverage: null });
  });

  it('lists visits by UTM campaign with their purchases, and never returns a tag that holds an address (AHM-320)', async () => {
    const s = await setup();
    const o = await s.order('#1', '2026-03-08T09:30:00.000Z', 500);
    const tag = (utmCampaign: string | null, utmSource: string | null = 'Facebook') => ({ utmCampaign, utmSource, utmMedium: 'cpc' });
    await s.session('2026-03-08T09:00:00.000Z', { orderId: o.id, orderLinkStatus: 'LINKED', addToCartCount: 1 }, tag('eid'));
    await s.session('2026-03-08T10:00:00.000Z', {}, tag(' eid '));
    await s.session('2026-03-08T11:00:00.000Z', {}, tag('winter', 'tiktok'));
    await s.session('2026-03-08T12:00:00.000Z', {}, tag('buyer@example.com'));
    await s.session('2026-03-08T13:00:00.000Z', {}, tag(null));
    const read = await service().funnel(s.storeId, { from: '2026-03-08', to: '2026-03-08' });
    expect(read.utmCampaigns).toMatchObject({ taggedSessions: 3, campaigns: 2, totalSessions: 5 });
    expect(read.utmCampaigns.items).toEqual([
      { campaign: 'eid', source: 'facebook', medium: 'cpc', sessions: 2, addToCartSessions: 1, checkoutStartedSessions: 0, purchaseSessions: 1 },
      { campaign: 'winter', source: 'tiktok', medium: 'cpc', sessions: 1, addToCartSessions: 0, checkoutStartedSessions: 0, purchaseSessions: 0 },
    ]);
  });
});
