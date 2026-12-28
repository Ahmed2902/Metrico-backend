import { describe, expect, it, vi } from 'vitest';
import type { AdvertisingAnalyticsReadRepository } from '../../../../src/modules/analytics/advertising-analytics/advertising-analytics.read.repository.js';
import type { AnalyticsRepository } from '../../../../src/modules/analytics-core/read/meta-analytics.repository.js';

const getEntityAggregateRows = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/modules/analytics/advertising-analytics/advertising-entity-analytics.read.repository.js', () => ({
  AdvertisingEntityAnalyticsReadRepository: class {
    getAggregateRows = getEntityAggregateRows;
  },
}));

import { AnalyticsWorkspace } from '../../../../src/modules/analytics/core/analytics.workspace.js';

const storeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const campaignId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const now = new Date('2026-09-03T12:00:00.000Z');
getEntityAggregateRows.mockResolvedValue([]);

function storeContext(
  inventoryIntelligenceMode = 'DISABLED',
  orderHistoryStatus: 'SUCCEEDED' | 'RUNNING' | 'FAILED' | null = 'SUCCEEDED',
) {
  return {
    id: storeId,
    currencyCode: 'USD',
    ianaTimezone: 'UTC',
    inventoryIntelligenceMode,
    shopifyConnection: {
      status: 'ACTIVE',
      scopes: ['read_orders', 'read_all_orders'],
      lastSyncedAt: now,
      syncRuns:
        orderHistoryStatus === null
          ? []
          : [
              {
                status: orderHistoryStatus,
                recordsRead: 100,
                recordsWritten: 95,
                finishedAt: orderHistoryStatus === 'SUCCEEDED' ? now : null,
              },
            ],
    },
    metaConnection: {
      status: 'ACTIVE',
      selectedAdAccountIds: ['act_101'],
    },
  };
}

function buildRepository(overrides: Partial<AnalyticsRepository> = {}) {
  return {
    getStoreContext: vi.fn().mockResolvedValue(storeContext()),
    getLatestSuccessfulOrderHistorySync: vi.fn().mockResolvedValue(null),
    getLatestMetaInsightSyncedAt: vi.fn().mockResolvedValue({ syncedAt: now }),
    getOrders: vi.fn().mockResolvedValue([]),
    getOrderSales: vi.fn().mockResolvedValue([]),
    getCommerceRows: vi.fn().mockResolvedValue([]),
    getVariantCosts: vi.fn().mockResolvedValue([]),
    getProductsPage: vi.fn().mockResolvedValue({ total: 0, items: [] }),
    getProduct: vi.fn().mockResolvedValue(null),
    getCollectionsPage: vi.fn().mockResolvedValue({ total: 0, items: [] }),
    getInventoryPage: vi.fn().mockResolvedValue({ total: 0, items: [] }),
    getVariantSalesRows: vi.fn().mockResolvedValue([]),
    getMetaRows: vi.fn().mockResolvedValue([]),
    getCampaignsPage: vi.fn().mockResolvedValue({ total: 0, items: [] }),
    getCampaign: vi.fn().mockResolvedValue(null),
    getAdSetsPage: vi.fn().mockResolvedValue({ total: 0, items: [] }),
    getAdSet: vi.fn().mockResolvedValue(null),
    getAdsPage: vi.fn().mockResolvedValue({ total: 0, items: [] }),
    getAd: vi.fn().mockResolvedValue(null),
    getCreativesPage: vi.fn().mockResolvedValue({ total: 0, items: [] }),
    getCreative: vi.fn().mockResolvedValue(null),
    ...overrides,
  } as unknown as AnalyticsRepository;
}

function buildAdvertisingRead(overrides: Partial<AdvertisingAnalyticsReadRepository> = {}) {
  return {
    getOverviewMetricRows: vi.fn().mockResolvedValue([]),
    getOverviewAggregateRows: vi.fn().mockResolvedValue([]),
    getOverviewMeta: vi.fn().mockResolvedValue({
      campaigns: 0,
      ads: 0,
      lastInsightsSyncedAt: now,
    }),
    ...overrides,
  } as unknown as AdvertisingAnalyticsReadRepository;
}

function workspace(
  repository: AnalyticsRepository,
  advertisingRead = buildAdvertisingRead(),
) {
  return new AnalyticsWorkspace(repository, advertisingRead);
}

describe('AnalyticsWorkspace', () => {
  it('composes Overview without mixing Meta attribution into Shopify commerce truth', async () => {
    const repository = buildRepository({
      getOrders: vi.fn().mockResolvedValue([
        {
          id: 'current-order',
          shopifyCreatedAt: new Date('2026-09-01T10:00:00.000Z'),
          processedAt: new Date('2026-09-01T10:00:00.000Z'),
          currencyCode: 'USD',
          currentSubtotalLineItemsQuantity: 2,
          currentTotalAmount: 120,
          currentTotalDiscountsAmount: 10,
          customerOrderIndex: 1,
          customerJourneyReady: true,
          refunds: [],
        },
        {
          id: 'comparison-order',
          shopifyCreatedAt: new Date('2026-08-25T10:00:00.000Z'),
          processedAt: new Date('2026-08-25T10:00:00.000Z'),
          currencyCode: 'USD',
          currentSubtotalLineItemsQuantity: 1,
          currentTotalAmount: 80,
          currentTotalDiscountsAmount: 0,
          customerOrderIndex: 2,
          customerJourneyReady: true,
          refunds: [],
        },
      ]),
    });
    const result = await workspace(repository).overview(storeId, { days: 7 }, now);

    expect(result.commerce.current).toMatchObject({ orders: 1, units: 2, orderValue: 120 });
    expect(result.commerce.comparison).toMatchObject({ orders: 1, units: 1, orderValue: 80 });
    expect(result.commerce.current.newOrders).toBe(1);
    expect(result.commerce.comparison.returningOrders).toBe(1);
    expect(result.advertising).toEqual([]);
    expect(result.blended.current.mer).toBeNull();
    expect(result.profitability.current).toMatchObject({ adSpend: 0, contributionAfterAds: null });
    expect(result.availability.shopify.lastSyncedAt).toEqual(now);
    expect(result.availability.shopify.lastStoreSyncedAt).toEqual(now);
  });

  it('counts every connected ad platform in the headline metrics, not Meta alone', async () => {
    const order = (id: string, date: string, total: number) => ({
      id, shopifyCreatedAt: new Date(date), processedAt: new Date(date), currencyCode: 'USD', currentSubtotalLineItemsQuantity: 1,
      currentTotalAmount: total, currentTotalDiscountsAmount: 0, customerOrderIndex: 1, customerJourneyReady: true, refunds: [],
    });
    const repository = buildRepository({
      getOrders: vi.fn().mockResolvedValue([order('a', '2026-09-01T10:00:00.000Z', 120), order('b', '2026-08-25T10:00:00.000Z', 80)]),
      getOrderSales: vi.fn().mockResolvedValue([
        { period: 'CURRENT', segment: 'NEW', day: '2026-09-01', orders: 1, sales: 100, unreadSales: 0, net: 100, unreadNet: 0 },
        { period: 'COMPARISON', segment: 'NEW', day: '2026-08-25', orders: 1, sales: 60, unreadSales: 0, net: 60, unreadNet: 0 },
      ]),
    });
    const spend = (unavailable: number, blocked: string | null = null) => vi.fn().mockResolvedValue({
      connectedProviders: ['TIKTOK', 'GOOGLE_ADS'], blocked,
      days: [
        { date: '2026-09-01', provider: 'TIKTOK', amount: 25, unavailable: 0 },
        { date: '2026-09-01', provider: 'GOOGLE_ADS', amount: 15, unavailable },
        { date: '2026-08-25', provider: 'TIKTOK', amount: 20, unavailable: 0 },
      ],
    });
    const read = (reader: ReturnType<typeof spend>) =>
      new AnalyticsWorkspace(repository, buildAdvertisingRead(), undefined, undefined, undefined, undefined, reader).overview(storeId, { days: 7 }, now);

    const whole = (await read(spend(0))).metrics;
    expect(whole.adSpend).toMatchObject({ value: 40, previous: 20, state: 'MEASURED', sources: ['TIKTOK', 'GOOGLE_ADS'] });
    expect(whole.blendedRoas).toMatchObject({ value: 2.5, previous: 3 });
    expect(whole.revenue).toMatchObject({ value: 100, previous: 60 });
    expect(whole.adSpend!.series!.current.find((p) => p.date === '2026-09-01')!.value).toBe(40);
    expect(whole.adSpend!.series!.current.find((p) => p.date === '2026-09-02')?.value ?? null).toBeNull();

    // An account in another currency: the known part is said, and no total or ratio is made from it.
    const partial = (await read(spend(1))).metrics;
    expect(partial.adSpend).toMatchObject({ value: null, knownValue: 40 });
    expect(partial.blendedRoas!.value).toBeNull();
    expect(partial.contributionAfterAds!.value).toBeNull();

    const blocked = (await read(spend(0, 'CHOOSE_CHANNEL'))).metrics;
    expect(blocked.adSpend).toMatchObject({ value: null, knownValue: null, state: 'UNKNOWN' });

    // Answers are stored, so a passing error must fail the read and not be kept as Unknown.
    await expect(read(vi.fn().mockRejectedValue(new Error('database busy')))).rejects.toThrow('database busy');
  });

  it('separates full-order-history authorization from synchronization readiness', async () => {
    const runningRepository = buildRepository({
      getStoreContext: vi.fn().mockResolvedValue(storeContext('DISABLED', 'RUNNING')),
      getLatestSuccessfulOrderHistorySync: vi.fn().mockResolvedValue(null),
    });
    const running = await workspace(runningRepository).overview(storeId, { days: 7 }, now);
    const ready = await workspace(
      buildRepository({ getStoreContext: vi.fn().mockResolvedValue(storeContext('DISABLED', 'SUCCEEDED')) }),
    ).overview(storeId, { days: 7 }, now);

    // Preserve the legacy meaning: fullOrderHistory reflects current authorization only.
    expect(running.availability.shopify.fullOrderHistoryAuthorized).toBe(true);
    expect(running.availability.shopify.fullOrderHistory).toBe(true);
    expect(running.availability.shopify.orderHistory).toMatchObject({
      authorization: 'ALL_ORDERS',
      syncReady: false,
      latestAttemptStatus: 'RUNNING',
      fullCoverageVerified: false,
    });
    expect(ready.availability.shopify.fullOrderHistory).toBe(true);
    expect(ready.availability.shopify.orderHistory.syncReady).toBe(true);
    expect(ready.availability.shopify.orderHistory.fullCoverageVerified).toBe(false);
  });

  it('preserves completed sync readiness while a newer retry is running', async () => {
    const successfulAt = new Date('2026-09-02T08:00:00.000Z');
    const repository = buildRepository({
      getStoreContext: vi.fn().mockResolvedValue(storeContext('DISABLED', 'RUNNING')),
      getLatestSuccessfulOrderHistorySync: vi.fn().mockResolvedValue({
        status: 'SUCCEEDED',
        recordsRead: 5_000,
        recordsWritten: 4_900,
        finishedAt: successfulAt,
      }),
    });

    const result = await workspace(repository).overview(storeId, { days: 7 }, now);

    expect(result.availability.shopify.fullOrderHistory).toBe(true);
    expect(result.availability.shopify.orderHistory).toMatchObject({
      syncReady: true,
      latestAttemptStatus: 'RUNNING',
      recordsRead: 5_000,
      recordsWritten: 4_900,
      finishedAt: successfulAt,
      fullCoverageVerified: false,
    });
    expect(repository.getLatestSuccessfulOrderHistorySync).toHaveBeenCalledWith(storeId);
  });

  it('reports actual latest Meta Insights freshness independently of the requested date window', async () => {
    const latest = new Date('2026-09-03T11:45:00.000Z');
    const advertisingRead = buildAdvertisingRead({
      getOverviewMeta: vi.fn().mockResolvedValue({
        campaigns: 3,
        ads: 14,
        lastInsightsSyncedAt: latest,
      }),
    });

    const result = await workspace(buildRepository(), advertisingRead).overview(
      storeId,
      { days: 7 },
      now,
    );

    expect(result.availability.meta.lastInsightsSyncedAt).toEqual(latest);
    expect(advertisingRead.getOverviewMeta).toHaveBeenCalledWith(storeId, ['act_101']);
  });

  it('uses compact advertising overview aggregates while preserving metrics and entity counts', async () => {
    const advertisingRead = buildAdvertisingRead({
      getOverviewAggregateRows: vi.fn().mockResolvedValue([
        {
          period: 'CURRENT',
          accountCurrency: 'USD',
          spend: 100,
          impressions: 1_000,
          clicks: 100,
          purchases: 2,
          purchaseValue: 240,
          weightedFrequency: 1_500,
          frequencyImpressions: 1_000,
          attributionSettings: ['7d_click_1d_view'],
        },
      ]),
      getOverviewMeta: vi.fn().mockResolvedValue({
        campaigns: 4,
        ads: 18,
        lastInsightsSyncedAt: now,
      }),
    });

    const result = await workspace(buildRepository(), advertisingRead).advertising(
      storeId,
      { days: 7 },
      now,
    );

    expect(result.connection).toEqual({ connected: true, status: 'ACTIVE', configured: true });
    expect(result.entityCounts).toEqual({ campaigns: 4, ads: 18 });
    expect(result.currencies[0]).toMatchObject({
      currency: 'USD',
      current: {
        spend: 100,
        purchases: 2,
        purchaseValue: 240,
        providerRoas: 2.4,
        averageDailyFrequency: 1.5,
      },
    });
    expect(result.attributionSettings).toEqual(['7d_click_1d_view']);
  });

  it('bounds campaign aggregate reads to the entities on the requested page', async () => {
    getEntityAggregateRows.mockClear();
    getEntityAggregateRows.mockResolvedValue([]);
    const repository = buildRepository({
      getCampaignsPage: vi.fn().mockResolvedValue({
        total: 1,
        items: [
          {
            id: campaignId,
            metaCampaignId: 'campaign-101',
            name: 'Prospecting',
            effectiveStatus: 'ACTIVE',
            configuredStatus: 'ACTIVE',
            objective: 'OUTCOME_SALES',
            buyingType: 'AUCTION',
            bidStrategy: null,
            dailyBudgetMinor: null,
            lifetimeBudgetMinor: null,
            budgetRemainingMinor: null,
            startTime: null,
            stopTime: null,
          },
        ],
      }),
    });
    const result = await workspace(repository).campaigns(
      storeId,
      { days: 30, page: 1, limit: 50 },
      now,
    );

    expect(result.items).toHaveLength(1);
    expect(repository.getMetaRows).not.toHaveBeenCalled();
    expect(getEntityAggregateRows).toHaveBeenCalledWith(expect.objectContaining({
      storeId,
      selectedAccountIds: ['act_101'],
      entityIds: [campaignId],
      kind: 'CAMPAIGN',
      currentFrom: expect.any(Date),
      currentTo: expect.any(Date),
      comparisonFrom: expect.any(Date),
      comparisonTo: expect.any(Date),
    }));
  });

  it('labels collection analytics as current-membership applied to historical order cohorts', async () => {
    const repository = buildRepository({
      getCollectionsPage: vi.fn().mockResolvedValue({
        total: 1,
        items: [
          {
            id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            shopifyCollectionId: 'gid://shopify/Collection/1',
            title: 'Summer',
            handle: 'summer',
            imageUrl: null,
            products: [],
          },
        ],
      }),
    });

    const result = await workspace(repository).collections(
      storeId,
      { days: 30, page: 1, limit: 50 },
      now,
    );

    expect(result.methodology).toBe('SHOPIFY_ORDER_COHORT_WITH_CURRENT_COLLECTION_MEMBERSHIP');
    expect(result.membershipSnapshot).toBe('CURRENT');
  });

  it('returns change blocks for each customer segment', async () => {
    const repository = buildRepository({
      getOrders: vi.fn().mockResolvedValue([
        {
          id: 'current-new',
          shopifyCreatedAt: new Date('2026-09-01T10:00:00.000Z'),
          processedAt: new Date('2026-09-01T10:00:00.000Z'),
          currencyCode: 'USD',
          currentSubtotalLineItemsQuantity: 1,
          currentTotalAmount: 100,
          currentTotalDiscountsAmount: 0,
          customerOrderIndex: 1,
          customerJourneyReady: true,
          refunds: [],
        },
        {
          id: 'comparison-new',
          shopifyCreatedAt: new Date('2026-08-25T10:00:00.000Z'),
          processedAt: new Date('2026-08-25T10:00:00.000Z'),
          currencyCode: 'USD',
          currentSubtotalLineItemsQuantity: 1,
          currentTotalAmount: 50,
          currentTotalDiscountsAmount: 0,
          customerOrderIndex: 1,
          customerJourneyReady: true,
          refunds: [],
        },
      ]),
    });

    const result = await workspace(repository).customers(storeId, { days: 7 }, now);

    expect(result.segments.new.change.orderValue).toBe(1);
    expect(result.segments.returning.change.orders).toBe(0);
    expect(result.segments.unknown.change.orders).toBe(0);
  });

  it('does not emit deterministic days cover unless inventory is trusted', async () => {
    const inventoryPage = {
      total: 1,
      items: [
        {
          id: 'inventory-item-1',
          tracked: true,
          sku: 'TEE-BLK-M',
          variant: {
            id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            shopifyVariantId: 'gid://shopify/ProductVariant/1',
            title: 'Medium',
            displayName: 'Core Tee - Medium',
            productId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            product: {
              id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
              shopifyProductId: 'gid://shopify/Product/1',
              title: 'Core Tee',
            },
          },
          currentLevels: [
            {
              available: 14,
              incoming: 0,
              committed: 2,
              onHand: 16,
              location: { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', name: 'Main' },
            },
          ],
        },
      ],
    };
    const salesRows = [
      {
        variantId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        quantity: 14,
        refundLines: [],
      },
    ];
    const disabledRepository = buildRepository({
      getInventoryPage: vi.fn().mockResolvedValue(inventoryPage),
      getVariantSalesRows: vi.fn().mockResolvedValue(salesRows),
    });
    const trustedRepository = buildRepository({
      getStoreContext: vi.fn().mockResolvedValue(storeContext('TRUSTED')),
      getInventoryPage: vi.fn().mockResolvedValue(inventoryPage),
      getVariantSalesRows: vi.fn().mockResolvedValue(salesRows),
    });

    const disabled = await workspace(disabledRepository).inventory(
      storeId,
      { days: 7, page: 1, limit: 50 },
      now,
    );
    const trusted = await workspace(trustedRepository).inventory(
      storeId,
      { days: 7, page: 1, limit: 50 },
      now,
    );

    expect(disabled.items[0]?.daysCover).toBeNull();
    expect(trusted.items[0]?.daysCover).toBe(7);
  });
});
