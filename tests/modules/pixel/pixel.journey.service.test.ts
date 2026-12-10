import { describe, expect, it, vi } from 'vitest';
import type { PixelJourneyRepository } from '../../../src/modules/pixel/journey/pixel-journey.repository.js';
import { PixelJourneyService } from '../../../src/modules/pixel/journey/pixel-journey.service.js';

const storeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const browserSessionId = 'event_session_001';
const visitorId = 'visitor_abcdefgh';
const retention = new Date('2026-12-03T12:00:00.000Z');
const fixedNow = new Date('2026-09-04T15:00:00.000Z');
const repairMarkerId = '11111111-1111-4111-8111-111111111111';

function event(input: Record<string, unknown>) {
  return {
    id: crypto.randomUUID(),
    eventId: crypto.randomUUID().replaceAll('-', '_'),
    eventName: 'PAGE_VIEW',
    eventAt: new Date('2026-09-04T10:00:00.000Z'),
    receivedAt: new Date('2026-09-04T10:00:01.000Z'),
    anonymousVisitorId: visitorId,
    pageUrl: 'https://shop.example/products/shoe',
    referrerUrl: null,
    landingPageUrl: 'https://shop.example/products/shoe',
    productExternalId: null,
    variantExternalId: null,
    collectionExternalId: null,
    quantity: null,
    shopifyCheckoutToken: null,
    shopifyOrderExternalId: null,
    utmSource: null,
    utmMedium: null,
    utmCampaign: null,
    utmContent: null,
    utmTerm: null,
    metaClickId: null,
    googleClickId: null,
    tiktokClickId: null,
    metaCampaignExternalId: null,
    metaAdSetExternalId: null,
    metaAdExternalId: null,
    retentionExpiresAt: retention,
    ...input,
  };
}

function buildRepository(events: Array<Record<string, unknown>>) {
  return {
    findSessionRepairMarker: vi.fn().mockResolvedValue({ id: repairMarkerId }),
    findSessionEvents: vi.fn().mockResolvedValue(events),
    resolveMetaHierarchy: vi.fn().mockResolvedValue({ campaigns: [], adSets: [], ads: [] }),
    resolveCommerceEntities: vi.fn().mockResolvedValue({ products: [], variants: [], collections: [] }),
    findOrderByExternalId: vi.fn().mockResolvedValue(null),
    replaceSessionReadModel: vi.fn().mockResolvedValue({ id: 'session-db-id' }),
    clearSessionRepair: vi.fn().mockResolvedValue({ count: 1 }),
    findDirtySessionKeys: vi.fn().mockResolvedValue([]),
    findPendingOrderSessions: vi.fn().mockResolvedValue([]),
    setOrderLink: vi.fn().mockResolvedValue({ count: 1 }),
    scheduleOrderLinkRetry: vi.fn().mockResolvedValue({ count: 1 }),
    deleteExpiredSessions: vi.fn().mockResolvedValue({ selected: 0, deleted: 0 }),
    listSessions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    getSession: vi.fn().mockResolvedValue(null),
    getSessionTimeline: vi.fn().mockResolvedValue([]),
    listVisitorSessions: vi.fn().mockResolvedValue([]),
    findDisplayEntities: vi.fn().mockResolvedValue([[], [], [], [], []]),
  } as unknown as PixelJourneyRepository;
}

describe('PixelJourneyService', () => {

  it('refreshes the order attribution evidence after a session is rebuilt, and a failure there never fails the rebuild', async () => {
    const repository = buildRepository([event({ eventId: 'event_attr_0001' }), event({ eventId: 'event_attr_0002', eventAt: new Date('2026-09-04T10:05:00.000Z') })]);
    const recomputeForSession = vi.fn().mockResolvedValue([]);
    const result = await new PixelJourneyService(repository, () => fixedNow, { recomputeForSession }).materializeSession(storeId, browserSessionId);
    expect(result).toEqual({ id: 'session-db-id' });
    expect(recomputeForSession).toHaveBeenCalledWith(storeId, {
      visitorId,
      orderId: null,
      startedAt: new Date('2026-09-04T10:00:00.000Z'),
      endedAt: new Date('2026-09-04T10:05:00.000Z'),
    });
    const failing = vi.fn().mockRejectedValue(new Error('evidence store down'));
    await expect(new PixelJourneyService(buildRepository([event({})]), () => fixedNow, { recomputeForSession: failing }).materializeSession(storeId, browserSessionId)).resolves.toEqual({ id: 'session-db-id' });
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it.each(['googleBraidedClickId', 'googleWebBraidedClickId'])('preserves distinct %s evidence and deduplicates its identical continuation', async (field) => {
    const repository = buildRepository([
      event({}),
      event({ [field]: 'braid-a' }),
      event({ [field]: 'braid-a' }),
      event({ [field]: 'braid-b' }),
    ]);
    await new PixelJourneyService(repository, () => fixedNow).materializeSession(storeId, browserSessionId);
    const touches = vi.mocked(repository.replaceSessionReadModel).mock.calls[0]![4];
    expect(touches).toHaveLength(3);
    expect(touches.map(touch => touch.source)).toEqual(['DIRECT', 'GOOGLE', 'GOOGLE']);
    expect(touches[1]).toMatchObject({ [field]: 'braid-a', acquisitionProvider: 'GOOGLE', acquisitionPaid: true });
    expect(touches[2]).toMatchObject({ [field]: 'braid-b', acquisitionProvider: 'GOOGLE', acquisitionPaid: true });
  });

  it('materializes Ad A -> Ad B touch history and links checkout to exact Shopify order truth', async () => {
    const productGid = 'gid://shopify/Product/1000';
    const variantGid = 'gid://shopify/ProductVariant/2000';
    const orderGid = 'gid://shopify/Order/9000';
    const events = [
      event({
        eventId: 'event_00000001',
        metaCampaignExternalId: '100',
        metaAdSetExternalId: '200',
        metaAdExternalId: '300',
        metaClickId: 'click-a',
      }),
      event({
        eventId: 'event_00000002',
        eventName: 'PRODUCT_VIEW',
        eventAt: new Date('2026-09-04T10:01:00.000Z'),
        receivedAt: new Date('2026-09-04T10:01:01.000Z'),
        productExternalId: productGid,
        variantExternalId: variantGid,
        metaCampaignExternalId: '100',
        metaAdSetExternalId: '200',
        metaAdExternalId: '300',
        metaClickId: 'click-a',
      }),
      event({
        eventId: 'event_00000003',
        eventAt: new Date('2026-09-04T14:00:00.000Z'),
        receivedAt: new Date('2026-09-04T14:00:01.000Z'),
        metaCampaignExternalId: '100',
        metaAdSetExternalId: '200',
        metaAdExternalId: '301',
        metaClickId: 'click-b',
      }),
      event({
        eventId: 'event_00000004',
        eventName: 'ADD_TO_CART',
        eventAt: new Date('2026-09-04T14:02:00.000Z'),
        receivedAt: new Date('2026-09-04T14:02:01.000Z'),
        productExternalId: productGid,
        variantExternalId: variantGid,
        quantity: 1,
        metaCampaignExternalId: '100',
        metaAdSetExternalId: '200',
        metaAdExternalId: '301',
        metaClickId: 'click-b',
      }),
      event({
        eventId: 'event_00000005',
        eventName: 'BEGIN_CHECKOUT',
        eventAt: new Date('2026-09-04T14:05:00.000Z'),
        receivedAt: new Date('2026-09-04T14:05:01.000Z'),
        shopifyCheckoutToken: 'checkout-token-1',
        metaCampaignExternalId: '100',
        metaAdSetExternalId: '200',
        metaAdExternalId: '301',
        metaClickId: 'click-b',
      }),
      event({
        eventId: 'event_00000006',
        eventName: 'CHECKOUT_COMPLETED',
        eventAt: new Date('2026-09-04T14:10:00.000Z'),
        receivedAt: new Date('2026-09-04T14:10:01.000Z'),
        shopifyCheckoutToken: 'checkout-token-1',
        shopifyOrderExternalId: orderGid,
        metaCampaignExternalId: '100',
        metaAdSetExternalId: '200',
        metaAdExternalId: '301',
        metaClickId: 'click-b',
      }),
    ];
    const repository = buildRepository(events);
    vi.mocked(repository.resolveMetaHierarchy).mockResolvedValue({
      campaigns: [{ id: 'campaign-db', metaCampaignId: '100' }],
      adSets: [
        {
          id: 'adset-db',
          metaAdSetId: '200',
          campaign: { id: 'campaign-db', metaCampaignId: '100' },
        },
      ],
      ads: [
        {
          id: 'ad-a-db',
          metaAdId: '300',
          campaign: { id: 'campaign-db', metaCampaignId: '100' },
          adSet: { id: 'adset-db', metaAdSetId: '200' },
        },
        {
          id: 'ad-b-db',
          metaAdId: '301',
          campaign: { id: 'campaign-db', metaCampaignId: '100' },
          adSet: { id: 'adset-db', metaAdSetId: '200' },
        },
      ],
    } as never);
    vi.mocked(repository.resolveCommerceEntities).mockResolvedValue({
      products: [{ id: 'product-db', shopifyProductId: productGid }],
      variants: [
        {
          id: 'variant-db',
          shopifyVariantId: variantGid,
          product: { id: 'product-db', shopifyProductId: productGid },
        },
      ],
      collections: [],
    } as never);
    vi.mocked(repository.findOrderByExternalId).mockResolvedValue({
      id: 'order-db',
      shopifyOrderId: orderGid,
    } as never);

    const service = new PixelJourneyService(repository, () => fixedNow);
    await service.materializeSession(storeId, browserSessionId);

    const [, , claimedMarker, aggregate, touches, products] = vi.mocked(
      repository.replaceSessionReadModel,
    ).mock.calls[0]!;
    expect(claimedMarker).toBe(repairMarkerId);
    expect(aggregate).toMatchObject({
      anonymousVisitorId: visitorId,
      eventCount: 6,
      productViewCount: 1,
      addToCartCount: 1,
      checkoutStartedAt: new Date('2026-09-04T14:05:00.000Z'),
      checkoutCompletedAt: new Date('2026-09-04T14:10:00.000Z'),
      shopifyCheckoutToken: 'checkout-token-1',
      shopifyOrderExternalId: orderGid,
      orderId: 'order-db',
      orderLinkStatus: 'LINKED',
      orderLinkAttemptCount: 0,
      orderLinkNextAttemptAt: null,
      dataQualityFlags: [],
      materializedAt: fixedNow,
      rollupDirtyAt: fixedNow,
    });
    expect(touches).toHaveLength(2);
    expect(
      touches.map((touch) => ({
        ordinal: touch.ordinal,
        ad: touch.metaAdExternalId,
        localAd: touch.metaAdId,
        status: touch.metaResolutionStatus,
      })),
    ).toEqual([
      { ordinal: 1, ad: '300', localAd: 'ad-a-db', status: 'EXACT' },
      { ordinal: 2, ad: '301', localAd: 'ad-b-db', status: 'EXACT' },
    ]);
    expect(products).toHaveLength(1);
    expect(products[0]).toMatchObject({
      shopifyProductExternalId: productGid,
      shopifyVariantExternalId: variantGid,
      productId: 'product-db',
      variantId: 'variant-db',
      resolutionStatus: 'EXACT',
      viewCount: 1,
      addToCartCount: 1,
    });
    expect(repository.clearSessionRepair).not.toHaveBeenCalled();
  });

  it('claims the repair generation captured before reading session events with the read-model write', async () => {
    const repository = buildRepository([event({ eventId: 'event_generation' })]);
    const service = new PixelJourneyService(repository, () => fixedNow);

    await service.materializeSession(storeId, browserSessionId);

    expect(repository.findSessionRepairMarker).toHaveBeenCalledWith(storeId, browserSessionId);
    expect(vi.mocked(repository.findSessionRepairMarker).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(repository.findSessionEvents).mock.invocationCallOrder[0]!,
    );
    expect(repository.replaceSessionReadModel).toHaveBeenCalledWith(
      storeId,
      browserSessionId,
      repairMarkerId,
      expect.any(Object),
      expect.any(Array),
      expect.any(Array),
      expect.any(Array),
    );
    expect(repository.clearSessionRepair).not.toHaveBeenCalled();
  });

  it('does not report a stale materialization as applied when its repair generation was superseded', async () => {
    const repository = buildRepository([event({ eventId: 'event_stale_generation' })]);
    vi.mocked(repository.replaceSessionReadModel).mockResolvedValue(null);
    const service = new PixelJourneyService(repository, () => fixedNow);

    await expect(service.materializeSession(storeId, browserSessionId)).resolves.toBeNull();
    expect(repository.clearSessionRepair).not.toHaveBeenCalled();
  });

  it('does not collapse source changes driven only by page/referrer URLs', async () => {
    const repository = buildRepository([
      event({
        eventId: 'event_unknown',
        pageUrl: null,
        landingPageUrl: null,
        referrerUrl: null,
      }),
      event({
        eventId: 'event_direct',
        eventAt: new Date('2026-09-04T10:01:00.000Z'),
        receivedAt: new Date('2026-09-04T10:01:01.000Z'),
        pageUrl: 'https://shop.example/',
        landingPageUrl: null,
        referrerUrl: null,
      }),
      event({
        eventId: 'event_referrer',
        eventAt: new Date('2026-09-04T10:02:00.000Z'),
        receivedAt: new Date('2026-09-04T10:02:01.000Z'),
        pageUrl: 'https://shop.example/',
        landingPageUrl: null,
        referrerUrl: 'https://example.org/',
      }),
    ]);
    const service = new PixelJourneyService(repository, () => fixedNow);

    await service.materializeSession(storeId, browserSessionId);

    const touches = vi.mocked(repository.replaceSessionReadModel).mock.calls[0]?.[4] ?? [];
    expect(touches.map((touch) => touch.source)).toEqual(['UNKNOWN', 'DIRECT', 'REFERRER']);
  });

  it('takes the session device class from the first event that has one and leaves it null otherwise', async () => {
    const withClass = buildRepository([
      event({ eventId: 'event_device_01', deviceClass: null }),
      event({ eventId: 'event_device_02', deviceClass: 'MOBILE' }),
    ]);
    await new PixelJourneyService(withClass, () => fixedNow).materializeSession(
      storeId,
      browserSessionId,
    );
    expect(vi.mocked(withClass.replaceSessionReadModel).mock.calls[0]![3]).toMatchObject({
      deviceClass: 'MOBILE',
    });

    const without = buildRepository([event({ eventId: 'event_device_03' })]);
    await new PixelJourneyService(without, () => fixedNow).materializeSession(
      storeId,
      browserSessionId,
    );
    expect(vi.mocked(without.replaceSessionReadModel).mock.calls[0]![3]).toMatchObject({
      deviceClass: null,
    });
  });

  it('keeps exact checkout evidence pending when Shopify order ingestion has not arrived yet', async () => {
    const orderGid = 'gid://shopify/Order/9999';
    const repository = buildRepository([
      event({
        eventId: 'event_pending_01',
        eventName: 'CHECKOUT_COMPLETED',
        shopifyCheckoutToken: 'checkout-pending',
        shopifyOrderExternalId: orderGid,
        metaCampaignExternalId: '100',
        metaAdSetExternalId: '200',
        metaAdExternalId: '999',
      }),
    ]);
    const service = new PixelJourneyService(repository, () => fixedNow);

    await service.materializeSession(storeId, browserSessionId);

    const [, , , aggregate, touches] = vi.mocked(repository.replaceSessionReadModel).mock.calls[0]!;
    expect(aggregate).toMatchObject({
      shopifyOrderExternalId: orderGid,
      orderId: null,
      orderLinkStatus: 'PENDING',
      orderLinkAttemptCount: 0,
      orderLinkNextAttemptAt: null,
    });
    expect(touches[0]).toMatchObject({
      metaAdExternalId: '999',
      metaResolutionStatus: 'UNRESOLVED',
    });
  });

  it('links pending sessions later when Shopify commerce truth becomes available', async () => {
    const orderGid = 'gid://shopify/Order/7777';
    const repository = buildRepository([]);
    vi.mocked(repository.findPendingOrderSessions).mockResolvedValue([
      { id: 'session-db', storeId, shopifyOrderExternalId: orderGid, orderLinkAttemptCount: 2 },
    ] as never);
    vi.mocked(repository.findOrderByExternalId).mockResolvedValue({
      id: 'order-db',
      shopifyOrderId: orderGid,
    } as never);
    const service = new PixelJourneyService(repository, () => fixedNow);

    await expect(service.linkPendingOrders()).resolves.toEqual({
      selected: 1,
      linked: 1,
      deferred: 0,
      stale: 0,
      stillPending: 0,
    });
    expect(repository.findPendingOrderSessions).toHaveBeenCalledWith(fixedNow, 100);
    expect(repository.setOrderLink).toHaveBeenCalledWith(
      'session-db',
      orderGid,
      'order-db',
      fixedNow,
    );
  });

  it('backs off unresolved orders so they rotate out of the next reconciliation batch', async () => {
    const orderGid = 'gid://shopify/Order/never-arrives';
    const repository = buildRepository([]);
    vi.mocked(repository.findPendingOrderSessions).mockResolvedValue([
      { id: 'session-db', storeId, shopifyOrderExternalId: orderGid, orderLinkAttemptCount: 0 },
    ] as never);
    const service = new PixelJourneyService(repository, () => fixedNow);

    await expect(service.linkPendingOrders()).resolves.toEqual({
      selected: 1,
      linked: 0,
      deferred: 1,
      stale: 0,
      stillPending: 1,
    });
    expect(repository.scheduleOrderLinkRetry).toHaveBeenCalledWith(
      'session-db',
      orderGid,
      1,
      new Date('2026-09-04T15:05:00.000Z'),
    );
  });

  it('repairs only explicit dirty-session queue entries', async () => {
    const repository = buildRepository([event({ eventId: 'event_repair' })]);
    vi.mocked(repository.findDirtySessionKeys).mockResolvedValue([
      { storeId, browserSessionId },
    ] as never);
    const service = new PixelJourneyService(repository, () => fixedNow);

    await expect(service.repairDirtySessions()).resolves.toEqual({
      selected: 1,
      materialized: 1,
      failed: 0,
    });
    expect(repository.findDirtySessionKeys).toHaveBeenCalledWith(100);
  });
});