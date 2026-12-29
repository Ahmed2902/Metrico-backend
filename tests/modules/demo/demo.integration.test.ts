import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { bostaStoreRouter } from '../../../src/modules/bosta/index.js';
import { paymentGatewayStoreRouter } from '../../../src/modules/payment-gateways/index.js';
import express from 'express';
import request from 'supertest';
import * as demoService from '../../../src/modules/demo/demo.service.js';
import { analyticsRouter } from '../../../src/modules/analytics/analytics.routes.js';
import { commerceRouter } from '../../../src/modules/commerce/commerce.routes.js';
import { pixelStoreRouter } from '../../../src/modules/pixel/pixel.routes.js';
import { shopifyStoreRouter } from '../../../src/modules/shopify/shopify.routes.js';
import { intelligenceRouter } from '../../../src/modules/intelligence/intelligence.routes.js';
import { rejectDemoMutations } from '../../../src/modules/demo/demo.middleware.js';
import { billingService } from '../../../src/modules/billing/billing.service.js';
import { STRIDE_PLAN_CATALOG } from '../../../src/modules/billing/billing.catalog.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';
import { errorHandler } from '../../../src/middleware/error-handler.js';
import { demoContext, isDemoData } from '../../../src/lib/data-mode.js';
import { livePrisma, prisma } from '../../../src/lib/prisma.js';
import { createDemoDataset } from '../../../src/modules/demo/demo.service.js';
import { demoId } from '../../../src/modules/demo/demo.fixture.js';
import { unifiedAdvertisingIntelligenceService } from '../../../src/modules/advertising/read/advertising-intelligence.service.js';
import { unifiedPaidEntityService } from '../../../src/modules/advertising/paid-entity/paid-entity.service.js';
import { advertisingDailyReadService } from '../../../src/modules/analytics/advertising-analytics/advertising-daily.read.service.js';
import { adsBoardService } from '../../../src/modules/ads/ads-board.service.js';
import { adsService } from '../../../src/modules/ads/ads.service.js';
import { unifiedProductAdsIntelligenceService } from '../../../src/modules/intelligence/product-ads/product-ads-intelligence.service.js';
import { unifiedDecisionService } from '../../../src/modules/intelligence/recommendations/decision.service.js';
import { tiktokMonitorService } from '../../../src/modules/analytics/tiktok-monitor/tiktok-monitor.service.js';
import { DashboardReadRepository } from '../../../src/modules/analytics/dashboard/dashboard.read.repository.js';
import { PixelJourneyService } from '../../../src/modules/pixel/journey/pixel-journey.service.js';

/** The two products the demo adds to the merchant's own, always named "Demo · …" (demo.products.ts). */
const DEMO_STORY_PRODUCTS = 6;

const storeId = demoId('test-store');
const now = new Date('2026-10-22T12:00:00Z');
let dataset: Awaited<ReturnType<typeof createDemoDataset>>;
beforeAll(async () => {
  dataset = await createDemoDataset(
    {
      store: {
        id: storeId,
        name: 'Test Store',
        shopifyShopId: '123',
        myshopifyDomain: 'metrico-testing.myshopify.com',
        currencyCode: 'USD',
        ianaTimezone: 'Africa/Cairo',
      },
      products: Array.from({ length: 4 }, (_, i) => ({
        id: demoId(`test-product:${i}`),
        shopifyProductId: `gid://shopify/Product/${100 + i}`,
        title: `Product ${i + 1}`,
        handle: `product-${i}`,
        imageUrl: `https://cdn.shopify.com/s/files/demo/product-${i}.jpg`,
        variants: [
          {
            id: demoId(`test-variant:${i}`),
            shopifyVariantId: `gid://shopify/ProductVariant/${200 + i}`,
            title: 'Default',
            price: 49 + i * 10,
            sku: `SKU-${i}`,
          },
          {
            id: demoId(`extra-variant:${i}`),
            shopifyVariantId: `gid://shopify/ProductVariant/${300 + i}`,
            title: 'Extra variant',
            price: 59 + i * 10,
            sku: `EXTRA-${i}`,
          },
        ],
      })),
    },
    now,
  );
}, 120_000);
afterAll(async () => {
  await dataset?.close();
});
const demo = <T>(work: () => T) => demoContext.run({ client: dataset.client }, work);
const range = { provider: 'TIKTOK' as const, days: 30 };
beforeEach(() => {
  const billing = {
    effectivePlan: 'PRO',
    accessActive: true,
    entitlements: STRIDE_PLAN_CATALOG.PRO,
    essentialsAdProvider: 'TIKTOK',
  };
  vi.spyOn(billingService, 'requireActive').mockImplementation(async () => {
    expect(isDemoData()).toBe(false);
    return billing as never;
  });
  vi.spyOn(billingService, 'requireAdProviderReadOnly').mockImplementation(async () => {
    expect(isDemoData()).toBe(false);
    return billing as never;
  });
});

describe('isolated demo through production repositories and rules', () => {
  it('materializes visits, filters, timelines and linked purchases matching the demo funnel', async () =>
    demo(async () => {
      const journey = new PixelJourneyService();
      const all = await journey.listSessions(storeId, { page: 1, limit: 25 });
      const totals = await prisma.storefrontBehaviorDaily.aggregate({
        where: { storeId, dimension: 'STORE' },
        _sum: { sessionCount: true, linkedPurchaseSessionCount: true },
      });
      const fromTikTok = await prisma.storefrontAttributionDaily.aggregate({ where: { storeId, dimension: 'SOURCE', source: 'TIKTOK' }, _sum: { linkedPurchaseSessionCount: true } });
      expect(all.pagination.total).toBe(totals._sum.sessionCount);
      expect(all.pagination.total).toBeGreaterThan(0);
      const purchases = await journey.listSessions(storeId, {
        page: 1, limit: 25, source: 'TIKTOK', checkoutCompleted: true,
      });
      expect(purchases.pagination.total).toBe(fromTikTok._sum.linkedPurchaseSessionCount);
      expect(totals._sum.linkedPurchaseSessionCount).toBeGreaterThan(purchases.pagination.total);
      const session = purchases.items[0]!;
      expect(session.orderLinkStatus).toBe('LINKED');
      expect(session.order?.id).toBeTruthy();
      const detail = await journey.getSession(storeId, session.id);
      expect(detail.timeline.length).toBe(detail.eventCount);
      expect(detail.timeline.at(-1)?.eventName).toBe('CHECKOUT_COMPLETED');
      expect(detail.products[0]?.productId).toBeTruthy();
      const visitor = await journey.getVisitorJourney(storeId, session.anonymousVisitorId!);
      expect(visitor.sessions.length).toBeGreaterThan(1);
      const direct = await journey.listSessions(storeId, {
        page: 1, limit: 25, source: 'DIRECT', checkoutCompleted: false,
      });
      expect(direct.items.length).toBeGreaterThan(0);
      expect(direct.items.every((item) => item.checkoutCompletedAt === null)).toBe(true);
    }));
  it('ranks actual demo product sales instead of returning an absent dashboard section', async () =>
    demo(async () => {
      const products = await new DashboardReadRepository().getTopProducts({
        storeId,
        days: 30,
        now,
      });
      expect(products.length).toBeGreaterThan(0);
      expect(products[0]!.netRevenue).toBeGreaterThan(0);
      expect(products[0]!.orderCount).toBeGreaterThan(0);
      expect(products.map((p) => p.netRevenue)).toEqual(
        products.map((p) => p.netRevenue).sort((a, b) => b - a),
      );
      expect(products.every((p) => /^(Product |Demo · )/.test(p.product.title))).toBe(true);
    }));

  it('returns a product from one real order, net of refunds, in the store calendar day', async () =>
    demo(async () => {
      const shop = await prisma.store.create({
        data: {
          id: demoId('single-order-store'),
          shopifyShopId: 'single-order-shop',
          name: 'Single order store',
          myshopifyDomain: 'one-order.myshopify.com',
          currencyCode: 'USD',
          ianaTimezone: 'Africa/Cairo',
        },
      });
      try {
        const product = await prisma.product.create({
          data: {
            storeId: shop.id,
            shopifyProductId: 'one-product',
            title: 'Everyday shirt',
            status: 'ACTIVE',
          },
        });
        const makeOrder = async (key: string, patch: Record<string, unknown> = {}) => {
          const order = await prisma.order.create({
            data: {
              storeId: shop.id,
              shopifyOrderId: key,
              name: key,
              shopifyCreatedAt: new Date('2026-10-23T22:30:00Z'),
              currencyCode: 'USD',
              currentTotalAmount: 100,
              isTest: false,
              ...patch,
            },
          });
          const line = await prisma.orderLineItem.create({
            data: {
              orderId: order.id,
              productId: product.id,
              shopifyLineItemId: key,
              title: product.title,
              quantity: 2,
              currentQuantity: 2,
              discountedTotal: 100,
            },
          });
          return { order, line };
        };
        const { order, line } = await makeOrder('paid-order');
        const refund = await prisma.refund.create({
          data: {
            orderId: order.id,
            shopifyRefundId: 'refund',
            totalRefunded: 50,
            currencyCode: 'USD',
          },
        });
        await prisma.refundLineItem.create({
          data: { refundId: refund.id, orderLineItemId: line.id, quantity: 1, subtotal: 50 },
        });
        await makeOrder('test-order', { isTest: true });
        await makeOrder('cancelled-order', { cancelledAt: new Date() });
        await makeOrder('foreign-currency', { currencyCode: 'EUR' });
        await makeOrder('previous-store-day', {
          shopifyCreatedAt: new Date('2026-10-23T20:30:00Z'),
        });
        const input = { storeId: shop.id, days: 1, from: '2026-10-24', to: '2026-10-24', now };
        expect(await new DashboardReadRepository().getTopProducts(input)).toEqual([
          {
            product: { id: product.id, title: product.title },
            orderCount: 1,
            netUnits: 1,
            netRevenue: 50,
            unknownRevenueLines: 0,
          },
        ]);
        expect(
          await new DashboardReadRepository().getTopProducts({
            ...input,
            storeId: demoId('no-such-store'),
          }),
        ).toEqual([]);
      } finally {
        await prisma.refundLineItem.deleteMany({
          where: { orderLineItem: { order: { storeId: shop.id } } },
        });
        await prisma.refund.deleteMany({ where: { order: { storeId: shop.id } } });
        await prisma.orderLineItem.deleteMany({ where: { order: { storeId: shop.id } } });
        await prisma.order.deleteMany({ where: { storeId: shop.id } });
        await prisma.product.deleteMany({ where: { storeId: shop.id } });
        await prisma.store.delete({ where: { id: shop.id } });
      }
    }));
  it('copies only the cached product image URL into the demo catalog', async () => {
    const store = vi
      .spyOn(livePrisma.store, 'findUnique')
      .mockResolvedValue({ id: storeId } as never);
    const products = vi.spyOn(livePrisma.product, 'findMany').mockResolvedValue([
      {
        id: demoId('test-product:0'),
        variants: [],
        rawJson: {
          vendor: 'Other merchant metadata',
          featuredMedia: { preview: { image: { url: 'https://cdn.shopify.com/product.jpg' } } },
        },
      },
      { id: demoId('test-product:1'), variants: [], rawJson: null },
    ] as never);
    try {
      const catalog = await demoService.readDemoCatalog(storeId);
      expect(catalog.products).toEqual([
        {
          id: demoId('test-product:0'),
          variants: [],
          imageUrl: 'https://cdn.shopify.com/product.jpg',
        },
        { id: demoId('test-product:1'), variants: [], imageUrl: null },
      ]);
    } finally {
      store.mockRestore();
      products.mockRestore();
    }
  });

  it('preserves Shopify identities and contains no billing and no credential to send events with', async () =>
    demo(async () => {
      expect(await prisma.product.count()).toBe(4 + DEMO_STORY_PRODUCTS);
      expect(await prisma.productVariant.count()).toBe(4 + DEMO_STORY_PRODUCTS);
      expect(await prisma.order.count()).toBeGreaterThan(100);
      expect(await prisma.advertisingDailyMetric.count()).toBeLessThanOrEqual(1600);
      expect(await prisma.tikTokInsightDaily.count()).toBeLessThanOrEqual(1500);
      const mappings = await prisma.advertisingProductMapping.findMany({
        include: { variant: true, product: true },
      });
      expect(mappings).toHaveLength(10);
      // Two ads show the demo's own gift box; the others keep the store's real products.
      const own = mappings.filter((m) => m.product.shopifyProductId === 'demo-product-giftbox');
      expect(own).toHaveLength(2);
      expect(
        mappings.filter((m) => !own.includes(m)).every(
          (m) =>
            m.product.shopifyProductId.startsWith('gid://shopify/Product/') &&
            m.variant?.shopifyVariantId.startsWith('gid://shopify/ProductVariant/'),
        ),
      ).toBe(true);
      expect(await prisma.storeSubscription.count()).toBe(0);
      // Purchases are shown as sent to TikTok, but nothing in this database could send one.
      expect(await prisma.conversionDestination.findMany({ select: { provider: true, accessTokenCiphertext: true } })).toEqual([{ provider: 'TIKTOK', accessTokenCiphertext: null }]);
      expect(await prisma.conversionDelivery.count({ where: { OR: [{ clickId: { not: null } }, { testCodeCiphertext: { not: null } }] } })).toBe(0);
    }));
  it('uses the same totals across overview, hierarchy, daily facts, and native TikTok monitor', async () =>
    demo(async () => {
      const overview = await unifiedAdvertisingIntelligenceService.read(storeId, range, now);
      const campaigns = await unifiedPaidEntityService.list(
        storeId,
        'CAMPAIGN',
        { ...range, page: 1, limit: 50 },
        now,
      );
      const monitor = await tiktokMonitorService.read(
        storeId,
        {
          days: 30,
          level: 'campaigns',
          page: 1,
          limit: 50,
          from: overview.window.current.from,
          to: overview.window.current.to,
        },
        now,
      );
      expect(campaigns.items).toHaveLength(1);
      const spend = campaigns.items.reduce((sum, item) => sum + (item.current.spend ?? 0), 0);
      expect(spend).toBeGreaterThan(0);
      expect(spend).toBeCloseTo(overview.providerEvidence[0]!.current.spend!, 2);
      expect(spend).toBeCloseTo(monitor.summary.currencies[0]!.spend, 2);
      expect(monitor.counts).toEqual({ campaigns: 1, groups: 1, ads: 2 });
      expect(overview.providerEvidence[0]!.current.providerRoas).toBeGreaterThan(0);
    }));
  it('keeps simultaneous live and demo query contexts separate', async () => {
    const liveCount = vi.spyOn(livePrisma.product, 'count').mockResolvedValue(77);
    const [simulated, live] = await Promise.all([
      demo(async () => {
        await Promise.resolve();
        return prisma.product.count();
      }),
      prisma.product.count(),
    ]);
    expect(simulated).toBe(4 + DEMO_STORY_PRODUCTS);
    expect(live).toBe(77);
    expect(liveCount).toHaveBeenCalledTimes(1);
    liveCount.mockRestore();
  });
  it('evaluates real product economics and deterministic recommendations', async () =>
    demo(async () => {
      const products = await unifiedProductAdsIntelligenceService.list(
        storeId,
        { ...range, page: 1, limit: 50 },
        now,
      );
      expect(products.items.length).toBeGreaterThan(0);
      const decisions = await unifiedDecisionService.read(storeId, { ...range, provider: 'ALL' }, now);
      expect(decisions.recommendations.length).toBeGreaterThan(0);
      const stockRisk = decisions.recommendations.find(
        (item) => item.ruleId === 'unified_inventory_paid_spend_conflict',
      );
      expect(stockRisk?.entityName).toMatch(/^Product /);
      expect(stockRisk?.evidence.currency).toBe('USD');
      expect(stockRisk?.evidence.campaignNames).toEqual(
        expect.arrayContaining(['Catalog sales']),
      );
      const campaignFinding = decisions.recommendations.find(
        (item) => item.entityType === 'CAMPAIGN',
      );
      expect(campaignFinding?.entityName).toBeTruthy();
      expect(campaignFinding?.evidence.currency).toBe('USD');
    }));
});

describe('demo Ads board (AHM-319)', () => {
  it('fills the board from the demo dataset and agrees with the Ads overview', async () => {
    // The demo is made on the day it is opened, so its ads were read today. Months later its channel would count as stopped.
    vi.useFakeTimers({ toFake: ['Date'], now });
    onTestFinished(() => void vi.useRealTimers());
    await demo(async () => {
      const board = await adsBoardService.board(storeId, { from: '2026-09-23', to: '2026-10-22', days: 30 });
      const overview = await adsService.overview(storeId, { from: '2026-09-23', to: '2026-10-22', days: 30 });
      expect(board.state).toBe('OK');
      const all = board.views!.all!;
      const tiktok = overview.channels.find((c) => c.provider === 'TIKTOK')!;
      expect(all.platforms.map((p) => p.channel)).toContain('tiktok');
      expect(all.platforms.find((p) => p.channel === 'tiktok')!.spend.value).toBeCloseTo(tiktok.spend.amount!, 1);
      expect(all.platforms.find((p) => p.channel === 'tiktok')!.roas.value).toBeCloseTo(tiktok.providerReported.roas!, 2);
      expect(all.roas.previous).not.toBeNull();
      expect(all.roas.series!.current).toHaveLength(30);
      expect(all.drill.frequency.value).toBeGreaterThan(1);
      expect(all.drill.unitsPerOrder.value).toBeGreaterThan(0);
      expect(all.drill.objectives.map((o) => o.label)).toEqual(['Sales', 'Google Shopping', 'Being seen']);
      // The account abroad counts at the rate of each day, the same here as on Money.
      const meta = overview.channels.find((c) => c.provider === 'META')!;
      expect(meta.dataQuality.fx).toMatchObject({ state: 'CONVERTED', accountCurrencies: expect.arrayContaining(['EUR']) });
      expect(meta.spend).toMatchObject({ state: 'KNOWN' });
      expect(meta.dataQuality.items.map((i) => i.code)).toContain('AD_SPEND_CONVERTED');
      expect(all.platforms.find((p) => p.channel === 'meta')!.spend.value).toBeCloseTo(meta.spend.amount!, 1);
      expect(all.drill.objectives.reduce((sum, o) => sum + o.spend.value!, 0)).toBeCloseTo(all.spend.value!, 1);
      // The chart by day adds up to the cards, for one platform and for all of them.
      const chart = (provider: 'META' | 'ALL') => advertisingDailyReadService.read(storeId, { provider, from: '2026-09-23', to: '2026-10-22', days: 30, breakdown: 'none' });
      const spent = (points: Array<{ spend: number }>) => points.reduce((sum, p) => sum + p.spend, 0);
      const [metaDays, allDays] = [await chart('META'), await chart('ALL')];
      expect(metaDays.converted).toMatchObject({ currency: overview.currency, leftOut: [] });
      expect(spent(metaDays.converted!.points)).toBeCloseTo(meta.spend.amount!, 1);
      expect(spent(allDays.converted!.points)).toBeCloseTo(all.spend.value!, 1);
      // The money differs from day to day, as it does on a real account.
      expect(new Set(all.spend.series!.current.map((d) => d.value)).size).toBeGreaterThan(20);
    });
  });
});

describe('demo HTTP boundary across analytics pages', () => {
  async function appFixture() {
    vi.spyOn(demoService, 'acquireDemoDataset').mockResolvedValue({
      client: dataset.client,
      release() {},
    });
    const token = await issueAccessToken(demoId('owner'), [{ storeId, role: 'OWNER' }]);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.context = {};
      next();
    });
    app.use(rejectDemoMutations);
    app.use('/v1/stores/:storeId/analytics', analyticsRouter);
    app.use('/v1/stores/:storeId/commerce', commerceRouter);
    app.use('/v1/stores/:storeId/pixel', pixelStoreRouter);
    app.use('/v1/stores/:storeId/integrations/shopify', shopifyStoreRouter);
    app.use('/v1/stores/:storeId/integrations/bosta', bostaStoreRouter);
    app.use('/v1/stores/:storeId/integrations/payment-gateways', paymentGatewayStoreRouter);
    app.use('/v1/stores/:storeId/intelligence', intelligenceRouter);
    app.use(errorHandler);
    return { app, token };
  }
  it.each(['analytics/product-ads/unified', 'analytics/advertising/unified/creatives'])(
    'does not let Demo unlock Pro access to %s on Essentials',
    async (path) => {
    const { app, token } = await appFixture();
    vi.spyOn(billingService, 'requireActive').mockImplementation(async () => {
      expect(isDemoData()).toBe(false);
      return {
        effectivePlan: 'ESSENTIALS',
        accessActive: true,
        entitlements: STRIDE_PLAN_CATALOG.ESSENTIALS,
      } as never;
    });
    vi.spyOn(billingService, 'portal').mockResolvedValue({
      mode: 'INTERNAL_TRIAL',
      url: null,
      message: '',
    });
    const response = await request(app)
      .get(`/v1/stores/${storeId}/${path}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Metrico-Data-Mode', 'demo');
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('PLAN_UPGRADE_REQUIRED');
    expect(response.body.dataMode.mode).toBe('DEMO');
    },
  );
  it('keeps authentication and tenant authorization before demo initialization', async () => {
    const { app, token } = await appFixture();
    const spy = vi.mocked(demoService.acquireDemoDataset);
    spy.mockClear();
    expect(
      (
        await request(app)
          .get(`/v1/stores/${storeId}/analytics/dashboard`)
          .set('X-Metrico-Data-Mode', 'demo')
      ).status,
    ).toBe(401);
    expect(
      (
        await request(app)
          .get(`/v1/stores/${demoId('other-store')}/analytics/dashboard`)
          .set('Authorization', `Bearer ${token}`)
          .set('X-Metrico-Data-Mode', 'demo')
      ).status,
    ).toBe(404);
    expect(spy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
  it.each([
    'analytics/dashboard',
    'analytics/overview',
    'analytics/performance',
    'analytics/products',
    'analytics/products/leaderboard',
    'analytics/collections',
    'analytics/inventory',
    'analytics/customers',
    'analytics/unified/home',
    'analytics/unified/home?provider=TIKTOK&days=30&from=2026-09-23&to=2026-10-22&fresh=true',
    'analytics/unified/decisions',
    'analytics/unified/data-quality',
    'analytics/advertising/unified/daily',
    'analytics/advertising/unified/campaigns',
    'analytics/advertising/unified/groups',
    'analytics/advertising/unified/ads',
    'analytics/product-ads/unified',
    'analytics/tiktok-monitor',
    'commerce/snapshot',
    'commerce/briefs',
    'pixel/analytics/overview',
    'pixel/analytics/devices',
    'pixel/analytics/products',
    'pixel/attribution/sources',
    'pixel/sessions',
    'integrations/shopify/products',
    'integrations/shopify/inventory',
    'integrations/shopify/orders',
    'integrations/bosta/status',
    'integrations/payment-gateways',
    'intelligence/snapshot',
    'intelligence/settings',
  ])('serves %s from the simulated database with explicit labeling', async (path) => {
    const { app, token } = await appFixture();
    const query =
      path === 'integrations/shopify/orders' || path === 'pixel/sessions' || path.includes('?')
        ? ''
        : '?from=2026-10-01&to=2026-10-21&provider=TIKTOK';
    const response = await request(app)
      .get(`/v1/stores/${storeId}/${path}${query}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Metrico-Data-Mode', 'demo');
    expect(response.status, JSON.stringify(response.body).slice(0, 500)).toBe(200);
    expect(response.body.dataMode).toMatchObject({ mode: 'DEMO', simulated: true, readOnly: true });
    expect(response.headers['cache-control']).toBe('no-store');
    if (path === 'pixel/sessions') expect(response.body.items.length).toBeGreaterThan(0);
    if (path === 'analytics/dashboard') {
      expect(response.body.sections.topProducts.available).toBe(true);
      expect(response.body.sections.topProducts.data.length).toBeGreaterThan(0);
    }
    if (path === 'analytics/inventory') {
      expect(response.body.items.length).toBeGreaterThan(0);
      const products = await dataset.client.product.findMany({
        where: { storeId },
        select: { id: true, status: true },
      });
      for (const item of response.body.items) {
        expect(item.product.status).toBe(
          products.find((product) => product.id === item.product.id)!.status,
        );
      }
    }
    vi.restoreAllMocks();
  });
  it('serves current catalog product images in demo without reading Shopify credentials', async () => {
    const { app, token } = await appFixture();
    const productId = demoId('test-product:0');
    const response = await request(app)
      .get(`/v1/stores/${storeId}/analytics/products/images?ids=${productId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Metrico-Data-Mode', 'demo');
    expect(response.status).toBe(200);
    expect(response.body.items).toEqual([
      { productId, imageUrl: 'https://cdn.shopify.com/s/files/demo/product-0.jpg' },
    ]);
    expect(await dataset.client.storeSubscription.count()).toBe(0);
    vi.restoreAllMocks();
  });
  it('filters campaign groups and ad pages on the server and includes safe media/product links', async () => {
    const { app, token } = await appFixture();
    const campaign = await dataset.client.advertisingCampaign.findFirstOrThrow({ where: { account: { provider: 'TIKTOK' } } });
    const group = await dataset.client.advertisingGroup.findFirstOrThrow({
      where: { campaignId: campaign.id },
    });
    const get = (path: string) =>
      request(app)
        .get(`/v1/stores/${storeId}/analytics/${path}`)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Metrico-Data-Mode', 'demo');
    const groups = await get(
      `advertising/unified/groups?provider=TIKTOK&campaignId=${campaign.id}`,
    );
    expect(groups.status).toBe(200);
    expect(groups.body.pagination.total).toBe(1);
    expect(groups.body.items[0].entity.campaign.id).toBe(campaign.id);
    // Without a picture on the creative, the one TikTok sent with the ad is shown.
    await dataset.client.advertisingCreative.updateMany({ where: { ads: { some: { groupId: group.id } } }, data: { imageUrl: null, thumbnailUrl: null } });
    await dataset.client.advertisingAd.updateMany({
      where: { groupId: group.id },
      data: {
        providerData: {
          thumbnailUrl: 'https://cdn.tiktok.com/ad-cover.jpg',
          videoId: 'video-1',
          tracking: { internalOnly: 'not-public' },
        },
      },
    });
    const ads = await get(
      `advertising/unified/ads?provider=ALL&groupId=${group.id}&limit=1&page=2`,
    );
    expect(ads.status).toBe(200);
    expect(ads.body.pagination).toMatchObject({ page: 2, total: 2, totalPages: 2 });
    expect(ads.body.items[0].entity.group.id).toBe(group.id);
    expect(ads.body.items[0].entity.metadata.productLinks[0].imageUrl).toMatch(
      /^https:\/\/cdn.shopify.com\//,
    );
    expect(ads.body.items[0].entity.metadata.thumbnailUrl).toBe(
      'https://cdn.tiktok.com/ad-cover.jpg',
    );
    expect(ads.body.items[0].entity.metadata.tracking).toBeUndefined();
    expect(JSON.stringify(ads.body)).not.toContain('DEMO_NO_CREDENTIALS');
    expect(ads.body.items[0].entity.metadata.rawJson).toBeUndefined();
    const foreign = await get(`advertising/unified/ads?campaignId=${demoId('foreign-campaign')}`);
    expect(foreign.status).toBe(200);
    expect(foreign.body.pagination.total).toBe(0);
    const searched = await get('advertising/unified/ads?search=Customer%20review&limit=1&page=2');
    expect(searched.status).toBe(200);
    expect(searched.body.pagination.total).toBe(5);
    expect(searched.body.items[0].entity.name).toContain('Customer review');
  });
  it('distinguishes expired product links and searches the bounded Shopify catalog', async () => {
    const { app, token } = await appFixture();
    const mapping = await dataset.client.advertisingProductMapping.findFirstOrThrow();
    const get = (path: string) =>
      request(app)
        .get(`/v1/stores/${storeId}/analytics/${path}`)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Metrico-Data-Mode', 'demo');
    await dataset.client.advertisingProductMapping.update({
      where: { id: mapping.id },
      data: { validUntil: now },
    });
    try {
      const review = await get('advertising/unified/ads?linkState=NEEDS_REVIEW');
      expect(review.status).toBe(200);
      // Its own, and the brand ad of the account abroad, which shows no product.
      expect(review.body.pagination.total).toBe(2);
      const expired = review.body.items.find((item: { entity: { id: string } }) => item.entity.id === mapping.adId);
      expect(expired.entity.metadata.productLinks).toEqual([]);
      const linked = await get('advertising/unified/ads?linkState=LINKED');
      expect(linked.body.pagination.total).toBe(9);
      const catalog = await get('products/catalog?search=product%201&limit=1');
      expect(catalog.status).toBe(200);
      expect(catalog.body.pagination.total).toBe(1);
      expect(catalog.body.items).toEqual([
        {
          id: demoId('test-product:0'),
          title: 'Product 1',
          imageUrl: 'https://cdn.shopify.com/s/files/demo/product-0.jpg',
        },
      ]);
    } finally {
      await dataset.client.advertisingProductMapping.update({
        where: { id: mapping.id },
        data: { validUntil: null },
      });
    }
  });
  it('labels array locations without losing demo inventory totals', async () => {
    const { app, token } = await appFixture();
    const response = await request(app)
      .get(`/v1/stores/${storeId}/integrations/shopify/locations`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Metrico-Data-Mode', 'demo');
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.dataMode).toMatchObject({
      mode: 'DEMO', simulated: true, readOnly: true, responseShape: 'ARRAY',
    });
    expect(response.body.items[0]).toMatchObject({ name: 'Demo warehouse' });
    expect(response.body.items[0].availableInventory).toBeGreaterThan(0);
  });
  it.each([
    'commerce/findings',
    'intelligence/recommendations/lifecycle',
    'integrations/shopify/sync',
    'integrations/bosta/fees',
    'integrations/payment-gateways/paymob/api-key',
    'pixel/debug/validate',
  ])('blocks mutations to %s before any service runs', async (path) => {
    const { app, token } = await appFixture();
    const response = await request(app)
      .patch(`/v1/stores/${storeId}/${path}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Metrico-Data-Mode', 'demo')
      .send({});
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('DEMO_READ_ONLY');
    vi.restoreAllMocks();
  });
});

