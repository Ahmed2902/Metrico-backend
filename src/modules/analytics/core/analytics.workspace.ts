import { AppError } from '../../../errors/app-error.js';
import { memoizeRequestRead } from '../../../lib/request-read-cache.js';
import { AdvertisingAnalyticsReadRepository } from '../advertising-analytics/advertising-analytics.read.repository.js';
import type { AdvertisingAnalyticsRepository } from '../advertising-analytics/advertising-analytics.repository.js';
import { AdvertisingAnalyticsService } from '../advertising-analytics/advertising-analytics.service.js';
import { resolveAnalyticsWindows, storeDate } from '../../../lib/store-dates.js';
import { metricChanges, percentChange } from '../../analytics-core/index.js';
import { AnalyticsRepository } from '../../analytics-core/index.js';
import type { AnalyticsListQuery, AnalyticsRangeQuery } from '../../analytics-core/index.js';
import { windowResponse } from '../../analytics-core/index.js';
import { CanonicalAnalyticsRepository } from './analytics.repository.js';
import { collectionAnalyticsReadService } from '../collections/collection-analytics.read.service.js';
import type { CollectionAnalyticsReadService } from '../collections/collection-analytics.read.service.js';
import { CommerceAnalyticsReadRepository } from '../../analytics-core/index.js';
import { CommerceAnalyticsService, type FreshenEconomics } from '../../analytics-core/index.js';
import { readAdSpend, unifiedAdvertisingService } from '../../advertising/index.js';
import { featureFlagService } from '../../feature-flags/index.js';
import { orderLineEconomicsService } from '../../costs/index.js';
import { overviewAdSpend, type ReadDailyAdSpend } from './overview-ad-spend.js';
import { buildOverviewMetrics, overviewMissing } from './overview-metrics.js';
import { readOverviewSeries } from './overview-series.js';
import { logger } from '../../../lib/logger.js';
import {
  legacyContributionAfterAds,
  legacyMer,
  legacySpendChange,
  resolveLegacyAdvertisingEvidence,
} from '../product-ads/legacy-ad-evidence.js';

type StoreContext = NonNullable<Awaited<ReturnType<AnalyticsRepository['getStoreContext']>>>;
type OrderHistorySync = NonNullable<StoreContext['shopifyConnection']>['syncRuns'][number];

/**
 * Stable analytics read side for Metrico.
 *
 * Workspaces compose source-domain facts for cross-domain analytical use-cases without
 * creating a second write model or coupling backend contracts to the current UI layout.
 */
export class AnalyticsWorkspace {
  private readonly commerce: CommerceAnalyticsService;
  private readonly advertisingService: AdvertisingAnalyticsService;

  constructor(
    private readonly repository: AnalyticsRepository = new AnalyticsRepository(),
    advertisingReadRepository: AdvertisingAnalyticsReadRepository = new AdvertisingAnalyticsReadRepository(),
    commerceReadRepository?: CommerceAnalyticsReadRepository,
    private readonly collectionReadService?: CollectionAnalyticsReadService,
    private readonly advertisingRepository: AdvertisingAnalyticsRepository = repository,
    freshen?: FreshenEconomics,
    /** Spend of every connected ad platform for the headline metrics. Without it they use Meta alone. */
    private readonly readDailyAdSpend?: ReadDailyAdSpend,
  ) {
    this.commerce = new CommerceAnalyticsService(repository, commerceReadRepository, freshen);
    this.advertisingService = new AdvertisingAnalyticsService(
      advertisingRepository,
      advertisingReadRepository,
    );
  }

  async overview(storeId: string, query: AnalyticsRangeQuery, now = new Date()) {
    const { store, windows } = await this.context(storeId, query, now);
    const latestOrderHistoryAttempt = store.shopifyConnection?.syncRuns[0] ?? null;
    const [commerce, advertising, profitabilityBase, latestSuccessfulOrderHistory, dailyAdSpend] =
      await Promise.all([
        this.commerce.summary(store, windows),
        this.advertisingService.overview(store, windows),
        this.commerce.profitabilityBase(store, windows),
        latestOrderHistoryAttempt?.status === 'SUCCEEDED'
          ? Promise.resolve(latestOrderHistoryAttempt)
          : memoizeRequestRead(`analytics:order-history:${storeId}`, () =>
              this.repository.getLatestSuccessfulOrderHistorySync(storeId),
            ),
        this.readDailyAdSpend?.(storeId, { from: windows.comparison.fromDate, to: windows.current.toDate, today: storeDate(now, store.ianaTimezone), timeZone: store.ianaTimezone }),
      ]);
    const allAds = dailyAdSpend ? overviewAdSpend(dailyAdSpend, windows) : null;

    // Daily series are an add-on: if they cannot be read the numbers still come back, without sparklines.
    const series = await readOverviewSeries(this.repository, this.advertisingRepository, store, windows, allAds?.byDay, allAds?.knownByDay).catch(
      (error: unknown) => {
        logger.warn({ storeId, error }, 'overview series unavailable');
        return undefined;
      },
    );

    const adEvidence = resolveLegacyAdvertisingEvidence(advertising.currencies, store.currencyCode);
    const currentSpend = adEvidence.current.spend;
    const comparisonSpend = adEvidence.comparison.spend;
    const currentMer = legacyMer(commerce.current.netSales, adEvidence.current);
    const comparisonMer = legacyMer(commerce.comparison.netSales, adEvidence.comparison);
    const bothPeriodsHaveSameCurrencyAdSpendEvidence =
      adEvidence.current.evidenceAvailable && adEvidence.comparison.evidenceAvailable;

    const currentProfitability = {
      netProductRevenue: profitabilityBase.current.netProductRevenue,
      cogs: profitabilityBase.current.cogs,
      costCoverage: profitabilityBase.current.costCoverage,
      contributionBeforeAds: profitabilityBase.current.contributionBeforeAds,
      unknownRevenueLines: profitabilityBase.current.unknownRevenueLines,
      recalculating: profitabilityBase.current.recalculating,
      unknownReasons: profitabilityBase.current.unknownReasons,
      adSpend: currentSpend,
      contributionAfterAds: legacyContributionAfterAds(
        profitabilityBase.current.contributionBeforeAds,
        adEvidence.current,
      ),
    };
    const comparisonProfitability = {
      netProductRevenue: profitabilityBase.comparison.netProductRevenue,
      cogs: profitabilityBase.comparison.cogs,
      costCoverage: profitabilityBase.comparison.costCoverage,
      contributionBeforeAds: profitabilityBase.comparison.contributionBeforeAds,
      unknownRevenueLines: profitabilityBase.comparison.unknownRevenueLines,
      recalculating: profitabilityBase.comparison.recalculating,
      unknownReasons: profitabilityBase.comparison.unknownReasons,
      adSpend: comparisonSpend,
      contributionAfterAds: legacyContributionAfterAds(
        profitabilityBase.comparison.contributionBeforeAds,
        adEvidence.comparison,
      ),
    };
    const profitabilityChange = {
      ...metricChanges(currentProfitability, comparisonProfitability),
      adSpend: legacySpendChange(adEvidence.current, adEvidence.comparison),
    };

    // `metrics` covers every connected ad platform; `profitability`, `advertising` and `blended` below stay Meta-only, as their names say.
    const headline = <C, P extends { contributionBeforeAds: number | null }, A extends { evidenceAvailable: boolean; spend: number }>(commercePeriod: C, profit: P, ads: A) => ({
      commerce: commercePeriod,
      profit: { ...profit, adSpend: ads.spend, contributionAfterAds: legacyContributionAfterAds(profit.contributionBeforeAds, ads) },
      ads,
    });

    return {
      window: windowResponse(windows),
      currency: store.currencyCode,
      methodology: {
        commerce: 'SHOPIFY_CURRENT_ORDER_VALUE_BY_ORDER_COHORT',
        productEconomics: 'SHOPIFY_PRODUCT_ORDER_COHORT_NET_OF_LINKED_REFUNDS',
        advertising: 'META_PROVIDER_ATTRIBUTION_GROUPED_BY_CURRENCY',
        blendedMer: 'SHOPIFY_NET_SALES_DIVIDED_BY_SAME_CURRENCY_META_SPEND',
        profitLabel: 'CONTRIBUTION_AFTER_ADS_NOT_NET_PROFIT',
      },
      commerce,
      metrics: buildOverviewMetrics({
        current: headline(commerce.current, currentProfitability, allAds?.current ?? adEvidence.current),
        comparison: headline(commerce.comparison, comparisonProfitability, allAds?.comparison ?? adEvidence.comparison),
        series,
        adSources: allAds?.sources,
        missing: { adSpend: allAds?.current.missing ?? [], ...overviewMissing(commerce.current.netSales, currentProfitability) },
      }),
      profitability: {
        current: currentProfitability,
        comparison: comparisonProfitability,
        change: profitabilityChange,
        sameCurrencyAdSpendAvailable: bothPeriodsHaveSameCurrencyAdSpendEvidence,
        sameCurrencyAdSpendAvailability: {
          current: adEvidence.current.evidenceAvailable,
          comparison: adEvidence.comparison.evidenceAvailable,
        },
        excludedMetaCurrencies: advertising.currencies
          .map((item) => item.currency)
          .filter((currency) => currency !== store.currencyCode),
      },
      advertising: advertising.currencies,
      blended: {
        current: {
          mer: currentMer,
          metaSpend: currentSpend,
          evidenceAvailable: adEvidence.current.evidenceAvailable,
        },
        comparison: {
          mer: comparisonMer,
          metaSpend: comparisonSpend,
          evidenceAvailable: adEvidence.comparison.evidenceAvailable,
        },
        change: {
          mer: percentChange(currentMer, comparisonMer),
          metaSpend: legacySpendChange(adEvidence.current, adEvidence.comparison),
        },
        sameCurrencySpendAvailable: bothPeriodsHaveSameCurrencyAdSpendEvidence,
        sameCurrencySpendAvailability: {
          current: adEvidence.current.evidenceAvailable,
          comparison: adEvidence.comparison.evidenceAvailable,
        },
      },
      availability: this.availability(
        store,
        advertising.lastInsightsSyncedAt,
        latestSuccessfulOrderHistory,
      ),
    };
  }

  async products(storeId: string, query: AnalyticsListQuery, now = new Date()) {
    const { store, windows } = await this.context(storeId, query, now);
    return this.commerce.products(store, windows, query.page, query.limit, {
      collectionId: query.collectionId,
      search: query.search,
      status: query.status,
    });
  }

  async product(storeId: string, productId: string, query: AnalyticsRangeQuery, now = new Date()) {
    const { store, windows } = await this.context(storeId, query, now);
    return this.commerce.product(store, windows, productId);
  }

  async collectionPerformance(
    storeId: string,
    collectionId: string,
    query: AnalyticsRangeQuery,
    now = new Date(),
  ) {
    const { store, windows } = await this.context(storeId, query, now);
    return this.commerce.collectionPerformance(store, windows, collectionId);
  }

  async collections(storeId: string, query: AnalyticsListQuery, now = new Date()) {
    const { store, windows } = await this.context(storeId, query, now);
    if (this.collectionReadService) {
      return this.collectionReadService.list({
        storeId: store.id,
        currency: store.currencyCode,
        windows,
        page: query.page,
        limit: query.limit,
      });
    }
    return this.commerce.collections(store, windows, query.page, query.limit);
  }

  async customers(storeId: string, query: AnalyticsRangeQuery, now = new Date()) {
    const { store, windows } = await this.context(storeId, query, now);
    return this.commerce.customers(store, windows);
  }

  async inventory(storeId: string, query: AnalyticsListQuery, now = new Date()) {
    const { store, windows } = await this.context(storeId, query, now);
    return this.commerce.inventory(store, windows, query.page, query.limit);
  }

  async advertising(storeId: string, query: AnalyticsRangeQuery, now = new Date()) {
    const { store, windows } = await this.context(storeId, query, now);
    return this.advertisingService.overview(store, windows);
  }

  async campaigns(storeId: string, query: AnalyticsListQuery, now = new Date()) {
    const { store, windows } = await this.context(storeId, query, now);
    return this.advertisingService.campaigns(store, windows, query.page, query.limit);
  }

  async campaign(
    storeId: string,
    campaignId: string,
    query: AnalyticsRangeQuery,
    now = new Date(),
  ) {
    const { store, windows } = await this.context(storeId, query, now);
    return this.advertisingService.campaign(store, windows, campaignId);
  }

  async adSets(storeId: string, query: AnalyticsListQuery, now = new Date()) {
    const { store, windows } = await this.context(storeId, query, now);
    return this.advertisingService.adSets(store, windows, query.page, query.limit);
  }

  async adSet(storeId: string, adSetId: string, query: AnalyticsRangeQuery, now = new Date()) {
    const { store, windows } = await this.context(storeId, query, now);
    return this.advertisingService.adSet(store, windows, adSetId);
  }

  async ads(storeId: string, query: AnalyticsListQuery, now = new Date()) {
    const { store, windows } = await this.context(storeId, query, now);
    return this.advertisingService.ads(store, windows, query.page, query.limit);
  }

  async ad(storeId: string, adId: string, query: AnalyticsRangeQuery, now = new Date()) {
    const { store, windows } = await this.context(storeId, query, now);
    return this.advertisingService.ad(store, windows, adId);
  }

  async creatives(storeId: string, query: AnalyticsListQuery, now = new Date()) {
    const { store, windows } = await this.context(storeId, query, now);
    return this.advertisingService.creatives(store, windows, query.page, query.limit);
  }

  async creative(
    storeId: string,
    creativeId: string,
    query: AnalyticsRangeQuery,
    now = new Date(),
  ) {
    const { store, windows } = await this.context(storeId, query, now);
    return this.advertisingService.creative(store, windows, creativeId);
  }

  private async context(storeId: string, query: AnalyticsRangeQuery, now: Date) {
    const baseStore = await this.loadStore(storeId);
    const store = this.scopeMetaAccount(baseStore, query.accountId);
    return {
      store,
      windows: resolveAnalyticsWindows(query, store.ianaTimezone, now),
    };
  }

  private scopeMetaAccount(store: StoreContext, accountId?: string): StoreContext {
    if (!accountId) return store;
    const selected = store.metaConnection?.selectedAdAccountIds ?? [];
    if (!store.metaConnection || !selected.includes(accountId)) {
      throw new AppError(
        'Meta ad account is not selected for this store',
        400,
        'META_AD_ACCOUNT_NOT_SELECTED',
      );
    }
    return {
      ...store,
      metaConnection: {
        ...store.metaConnection,
        selectedAdAccountIds: [accountId],
      },
    };
  }

  private availability(
    store: StoreContext,
    lastInsightsSyncedAt: Date | null,
    latestSuccessfulOrderHistory: OrderHistorySync | null,
  ) {
    const shopify = store.shopifyConnection;
    const latestOrderHistoryAttempt = shopify?.syncRuns[0] ?? null;
    const successfulOrderHistory =
      latestOrderHistoryAttempt?.status === 'SUCCEEDED'
        ? latestOrderHistoryAttempt
        : latestSuccessfulOrderHistory;
    const fullOrderHistoryAuthorized = Boolean(shopify?.scopes.includes('read_all_orders'));
    const orderHistoryReady = Boolean(successfulOrderHistory);

    return {
      shopify: {
        connected: shopify?.status === 'ACTIVE',
        lastSyncedAt: shopify?.lastSyncedAt ?? null,
        lastStoreSyncedAt: shopify?.lastSyncedAt ?? null,
        fullOrderHistoryAuthorized,
        fullOrderHistory: fullOrderHistoryAuthorized,
        orderHistory: {
          authorization: fullOrderHistoryAuthorized ? 'ALL_ORDERS' : 'RECENT_ORDERS',
          syncReady: orderHistoryReady,
          latestAttemptStatus: latestOrderHistoryAttempt?.status ?? null,
          recordsRead: successfulOrderHistory?.recordsRead ?? 0,
          recordsWritten: successfulOrderHistory?.recordsWritten ?? 0,
          finishedAt: successfulOrderHistory?.finishedAt ?? null,
          fullCoverageVerified: false,
        },
      },
      meta: {
        connected: store.metaConnection?.status === 'ACTIVE',
        selectedAdAccounts: store.metaConnection?.selectedAdAccountIds.length ?? 0,
        lastInsightsSyncedAt,
      },
      inventoryMode: store.inventoryIntelligenceMode,
    };
  }

  private async loadStore(storeId: string): Promise<StoreContext> {
    const store = await memoizeRequestRead(`analytics:store-context:${storeId}`, () =>
      this.repository.getStoreContext(storeId),
    );
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return store;
  }
}

export const analyticsWorkspace = new AnalyticsWorkspace(
  new AnalyticsRepository(),
  new AdvertisingAnalyticsReadRepository(),
  new CommerceAnalyticsReadRepository(),
  collectionAnalyticsReadService,
  new CanonicalAnalyticsRepository(),
  // A report brings its window's line rows up to date (bounded), so a new order or a cost edit shows without waiting for the sweep.
  (storeId, from, to) => orderLineEconomicsService.ensureWindow(storeId, from, to),
  // A failed read fails the overview: answers are stored until source data changes, so an Unknown from a passing error would stick.
  // The same step as Money, so a day no ad account was read for is Unknown here too.
  (storeId, range) => readAdSpend({ advertising: unifiedAdvertisingService, flags: featureFlagService }, storeId, range),
);
