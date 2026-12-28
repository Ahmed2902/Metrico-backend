import { courierSalesOf, type ReadCourierSales } from '../../../lib/closed-parcels.js';
import { AppError } from '../../../errors/app-error.js';
import { unifiedAdvertisingScopeService, type UnifiedAdvertisingScopeService } from '../../advertising/index.js';
import { UnifiedAdvertisingRepository, type UnifiedAdvertisingAccountRow, type UnifiedAdvertisingMetricRow, type UnifiedAdvertisingPeriod, type UnifiedAdvertisingProvider } from '../../advertising/index.js';
import type { UnifiedAdvertisingListQuery, UnifiedAdvertisingRangeQuery } from '../../advertising/index.js';
import { IntelligenceCommerceReadRepository } from '../read/intelligence-commerce.read.repository.js';
import { IntelligenceContextReadRepository } from '../../analytics-core/index.js';
import { IntelligenceStorefrontReadRepository } from '../read/intelligence-storefront.read.repository.js';
import { resolveAnalyticsWindows } from '../../../lib/store-dates.js';
import { percentChange } from '../../analytics-core/index.js';
import { CommerceAnalyticsReadRepository } from '../../analytics-core/index.js';
import { pagination } from '../../analytics-core/index.js';
import { UnifiedProductAdsRepository, type UnifiedMappingAccountingRow, type UnifiedProductMappingRow } from './product-ads.repository.js';
import type { Confidence, MappingResolution} from './product-ads.helpers.js';
import { mappedSpendByMethod, reconcileSpend } from './product-ads.reconciliation.js';
import { MIN_AUTOMATIC_MAPPING_CONFIDENCE, MIN_COST_COVERAGE, afterAdsReasons, aggregateAdRows, commerceFromAggregate, insertRanked, inventoryStatus, pixelMetrics, rankCompare } from './product-ads.helpers.js';

export class UnifiedProductAdsService {
  constructor(
    private readonly scope: UnifiedAdvertisingScopeService = unifiedAdvertisingScopeService,
    private readonly advertising: UnifiedAdvertisingRepository = new UnifiedAdvertisingRepository(),
    private readonly repository: UnifiedProductAdsRepository = new UnifiedProductAdsRepository(),
    private readonly commerce: CommerceAnalyticsReadRepository = new CommerceAnalyticsReadRepository(),
    private readonly intelligenceCommerce: IntelligenceCommerceReadRepository =
      new IntelligenceCommerceReadRepository(),
    private readonly storefront: IntelligenceStorefrontReadRepository =
      new IntelligenceStorefrontReadRepository(),
    private readonly context: IntelligenceContextReadRepository =
      new IntelligenceContextReadRepository(),
    private courierSales: ReadCourierSales | null = null,
  ) {}

  /** Handed in by the composition root: the modules that know the courier depend on this one. */
  useCourierSales(read: ReadCourierSales) {
    this.courierSales = read;
  }

  async list(storeId: string, query: UnifiedAdvertisingListQuery, now = new Date()) {
    const dataset = await this.load(storeId, query, now, {
      page: query.page,
      limit: query.limit,
    });
    const ranked: Array<
      NonNullable<ReturnType<UnifiedProductAdsService['productItem']>>
    > = [];
    for (const productId of dataset.productIds) {
      const item = this.productItem(productId, dataset);
      if (item) insertRanked(ranked, item, query.limit, rankCompare);
    }
    return {
      ...this.header(dataset, query),
      recalculating: ranked.some((item) => item.current.commerce.recalculating || item.comparison.commerce.recalculating),
      summary: dataset.summary,
      items: ranked,
      pagination: pagination(query.page, query.limit, dataset.total),
    };
  }

  async detail(
    storeId: string,
    productId: string,
    query: UnifiedAdvertisingRangeQuery,
    now = new Date(),
  ) {
    const dataset = await this.load(storeId, query, now, {
      page: 1,
      limit: 1,
      productId,
    });
    const item = this.productItem(productId, dataset);
    if (!item) throw new AppError('Product not found', 404, 'PRODUCT_NOT_FOUND');
    const recalculating = item.current.commerce.recalculating || item.comparison.commerce.recalculating;
    return { ...this.header(dataset, query), recalculating, summary: dataset.summary, ...item };
  }

  private async load(
    storeId: string,
    query: UnifiedAdvertisingRangeQuery,
    now: Date,
    page: { page: number; limit: number; productId?: string },
  ) {
    const context = await this.context.getContext(storeId);
    if (!context) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const windows = resolveAnalyticsWindows(
      { from: query.from, to: query.to, days: query.days },
      context.ianaTimezone,
      now,
    );
    const scope = await this.scope.resolve({
      storeId,
      provider: query.provider,
      accountId: query.accountId,
      currency: query.currency,
    });
    const accountIds = scope.accounts.map((account) => account.id);
    const historyComplete =
      context.shopifyConnection?.status === 'ACTIVE' &&
      context.successfulOrderHistorySync?.status === 'SUCCEEDED';

    const [totalRows, accountingRows, candidates] = await Promise.all([
      this.advertising.metricRows({
        accounts: scope.accounts,
        currentFrom: windows.current.metaFrom,
        currentTo: windows.current.metaTo,
        comparisonFrom: windows.comparison.metaFrom,
        comparisonTo: windows.comparison.metaTo,
      }),
      this.repository.mappingAccountingRows({
        storeId,
        accounts: scope.accounts,
        currency: context.currencyCode,
        currentFrom: windows.current.metaFrom,
        currentTo: windows.current.metaTo,
        comparisonFrom: windows.comparison.metaFrom,
        comparisonTo: windows.comparison.metaTo,
      }),
      this.repository.rankedProductCandidates({
        storeId,
        accountIds,
        currency: context.currencyCode,
        currentFrom: windows.current.instantFrom,
        currentTo: windows.current.instantTo,
        comparisonFrom: windows.comparison.instantFrom,
        comparisonTo: windows.comparison.instantTo,
        metricCurrentFrom: windows.current.metaFrom,
        metricCurrentTo: windows.current.metaTo,
        metricComparisonFrom: windows.comparison.metaFrom,
        metricComparisonTo: windows.comparison.metaTo,
        historyComplete,
        page: page.page,
        limit: page.limit,
        productId: page.productId,
      }),
    ]);

    const productIds = candidates.productIds;
    const courierSales = await courierSalesOf(this.courierSales, storeId, windows);
    const [mappings, resolutionRows, commerceRows, inventoryRows, storefrontRows, identities] =
      await Promise.all([
        this.repository.activeMappings(storeId, accountIds, productIds),
        this.repository.mappingResolutionsForProducts(storeId, accountIds, productIds),
        this.commerce.getProductEconomicsAggregates({
          storeId,
          currency: context.currencyCode,
          currentFrom: windows.current.instantFrom,
          currentTo: windows.current.instantTo,
          comparisonFrom: windows.comparison.instantFrom,
          comparisonTo: windows.comparison.instantTo,
          productIds,
          courierSales,
        }),
        this.intelligenceCommerce.getInventoryEvidenceAggregates(storeId, productIds),
        this.storefront.getEvidence({
          storeId,
          currentFrom: new Date(`${windows.current.fromDate}T00:00:00.000Z`),
          currentTo: new Date(`${windows.current.toDate}T00:00:00.000Z`),
          comparisonFrom: new Date(`${windows.comparison.fromDate}T00:00:00.000Z`),
          comparisonTo: new Date(`${windows.comparison.toDate}T00:00:00.000Z`),
          productIds,
        }),
        this.repository.productIdentities(storeId, productIds),
      ]);

    const resolutions = new Map<string, MappingResolution>(
      resolutionRows.map((row) => [row.adId, row]),
    );
    const adIds = resolutionRows.map((row) => row.adId);
    const adRows = await this.repository.adMetricRows({
      accounts: scope.accounts,
      adIds,
      currentFrom: windows.current.metaFrom,
      currentTo: windows.current.metaTo,
      comparisonFrom: windows.comparison.metaFrom,
      comparisonTo: windows.comparison.metaTo,
    });
    const identitiesById = new Map(identities.map((product) => [product.id, product]));
    const commerceCurrent = new Map(
      commerceRows
        .filter((row) => row.period === 'CURRENT')
        .map((row) => [row.productId, row]),
    );
    const commerceComparison = new Map(
      commerceRows
        .filter((row) => row.period === 'COMPARISON')
        .map((row) => [row.productId, row]),
    );
    const inventoryByProduct = new Map(inventoryRows.map((row) => [row.productId, row]));
    const storefrontByProduct = new Map(
      storefrontRows
        .filter((row) => row.dimension === 'PRODUCT' && row.productId !== null)
        .map((row) => [`${row.productId}:${row.period}`, row]),
    );
    const accountsById = new Map(scope.accounts.map((account) => [account.id, account]));
    const exactAdsByProduct = new Map<string, MappingResolution[]>();
    for (const resolution of resolutions.values()) {
      if (resolution.classification !== 'EXACT' || !resolution.productId) continue;
      const values = exactAdsByProduct.get(resolution.productId) ?? [];
      values.push(resolution);
      exactAdsByProduct.set(resolution.productId, values);
    }
    const summary = this.totalAccounting({
      accounts: scope.accounts,
      totalRows,
      accountingRows,
      storeCurrency: context.currencyCode,
    });
    return {
      storeId,
      context,
      windows,
      accounts: scope.accounts,
      accountsById,
      mappings,
      resolutions,
      adRows,
      totalRows,
      productIds,
      total: candidates.total,
      identitiesById,
      commerceCurrent,
      commerceComparison,
      inventoryByProduct,
      storefrontByProduct,
      exactAdsByProduct,
      historyComplete,
      summary,
    };
  }

  private totalAccounting(input: {
    accounts: UnifiedAdvertisingAccountRow[];
    totalRows: UnifiedAdvertisingMetricRow[];
    accountingRows: UnifiedMappingAccountingRow[];
    storeCurrency: string;
  }) {
    const compatibleAccounts = input.accounts.filter(
      (account) => account.currency === input.storeCurrency,
    );
    const forPeriod = (period: UnifiedAdvertisingPeriod) => {
      const totalPeriod = input.totalRows.filter(
        (row) => row.period === period && row.currency === input.storeCurrency,
      );
      const observedAccounts = new Set(totalPeriod.map((row) => row.accountId));
      const missingAccountIds = compatibleAccounts
        .filter((account) => !observedAccounts.has(account.id))
        .map((account) => account.id);
      const totalEvidenceAvailable =
        compatibleAccounts.length > 0 && missingAccountIds.length === 0;
      const compatibleSpend = totalEvidenceAvailable
        ? totalPeriod.reduce((sum, row) => sum + row.spend, 0)
        : null;
      const periodRows = input.accountingRows.filter((row) => row.period === period);
      const exactRows = periodRows.filter((row) => row.classification === 'EXACT');
      const exactMappedSpend = exactRows.reduce((sum, row) => sum + row.spend, 0);
      const sharedSpend = periodRows
        .filter((row) => row.classification === 'SHARED')
        .reduce((sum, row) => sum + row.spend, 0);
      const ambiguousObservedSpend = periodRows
        .filter((row) => row.classification === 'AMBIGUOUS')
        .reduce((sum, row) => sum + row.spend, 0);
      const knownAllocated = exactMappedSpend + sharedSpend;
      const unmappedSpend =
        compatibleSpend === null ? null : Math.max(0, compatibleSpend - knownAllocated);
      const mappedByProvider = new Map<UnifiedAdvertisingProvider, number>();
      for (const row of exactRows) {
        mappedByProvider.set(row.provider, (mappedByProvider.get(row.provider) ?? 0) + row.spend);
      }
      return {
        evidenceAvailable: totalEvidenceAvailable,
        compatiblePaidSpend: compatibleSpend,
        exactMappedSpend,
        sharedSpend,
        unmappedSpend,
        ambiguousObservedSpend,
        mappingCoverage:
          compatibleSpend !== null && compatibleSpend > 0
            ? exactMappedSpend / compatibleSpend
            : null,
        // Mapped plus unmapped equals total spend; unmapped is split by reason and never spread over products (AHM-191).
        reconciliation: reconcileSpend({
          totalSpend: compatibleSpend,
          exactSpend: exactMappedSpend,
          sharedSpend,
          ambiguousSpend: ambiguousObservedSpend,
        }),
        missingAccountIds,
        exactMappedSpendByProvider: [...mappedByProvider.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([provider, spend]) => ({ provider, spend })),
      };
    };
    const current = forPeriod('CURRENT');
    const comparison = forPeriod('COMPARISON');
    return {
      currency: input.storeCurrency,
      current,
      comparison,
      change: {
        compatiblePaidSpend: percentChange(
          current.compatiblePaidSpend,
          comparison.compatiblePaidSpend,
        ),
        exactMappedSpend: percentChange(current.exactMappedSpend, comparison.exactMappedSpend),
        sharedSpend: percentChange(current.sharedSpend, comparison.sharedSpend),
        unmappedSpend: percentChange(current.unmappedSpend, comparison.unmappedSpend),
        mappingCoverage: percentChange(current.mappingCoverage, comparison.mappingCoverage),
      },
      limitations: [
        ...(input.accounts.length === 0
          ? ['No selected advertising account is available for this scope; paid-media totals are unavailable.']
          : []),
        'Shared and ambiguous spend is never allocated to Shopify products.',
        'Performance Max or Shopping spend without defensible product-level canonical mappings remains unmapped.',
        'Provider-attributed conversions/value remain provider evidence and are not Shopify revenue.',
      ],
    };
  }

  private productItem(
    productId: string,
    dataset: Awaited<ReturnType<UnifiedProductAdsService['load']>>,
  ) {
    const product = dataset.identitiesById.get(productId);
    if (!product || product.deletedAt !== null) return null;
    const currentCommerce = commerceFromAggregate(
      dataset.commerceCurrent.get(productId),
      dataset.historyComplete,
    );
    const comparisonCommerce = commerceFromAggregate(
      dataset.commerceComparison.get(productId),
      dataset.historyComplete,
    );
    const exactAds = dataset.exactAdsByProduct.get(productId) ?? [];
    const exactAdIds = new Set(exactAds.map((resolution) => resolution.adId));
    const currentAdRows = dataset.adRows.filter(
      (row) =>
        row.period === 'CURRENT' &&
        exactAdIds.has(row.adId) &&
        row.currency === dataset.context.currencyCode,
    );
    const comparisonAdRows = dataset.adRows.filter(
      (row) =>
        row.period === 'COMPARISON' &&
        exactAdIds.has(row.adId) &&
        row.currency === dataset.context.currencyCode,
    );
    const currentAdvertising = aggregateAdRows(currentAdRows, dataset.accountsById);
    const comparisonAdvertising = aggregateAdRows(comparisonAdRows, dataset.accountsById);
    const currentObservedAds = new Set(currentAdRows.map((row) => row.adId));
    const comparisonObservedAds = new Set(comparisonAdRows.map((row) => row.adId));
    const currentMappingEvidenceComplete =
      exactAds.length > 0 && exactAds.every((mapping) => currentObservedAds.has(mapping.adId));
    const comparisonMappingEvidenceComplete =
      exactAds.length > 0 &&
      exactAds.every((mapping) => comparisonObservedAds.has(mapping.adId));
    const currentContributionAfterAds =
      currentCommerce.contributionBeforeAds !== null &&
      currentMappingEvidenceComplete &&
      currentAdvertising.spend !== null
        ? currentCommerce.contributionBeforeAds - currentAdvertising.spend
        : null;
    const comparisonContributionAfterAds =
      comparisonCommerce.contributionBeforeAds !== null &&
      comparisonMappingEvidenceComplete &&
      comparisonAdvertising.spend !== null
        ? comparisonCommerce.contributionBeforeAds - comparisonAdvertising.spend
        : null;
    const inventory = dataset.inventoryByProduct.get(productId);
    const currentNetUnits = currentCommerce.netUnits;
    // The stock forecast's pace where there is one, so days of stock are the same here and on the Inventory pages.
    const unitsPerDay =
      inventory?.forecastUnitsPerDay ?? (currentNetUnits === null ? null : currentNetUnits / dataset.windows.days);
    const inventoryView = inventoryStatus({
      trusted: dataset.context.inventoryIntelligenceMode === 'TRUSTED',
      available: inventory?.available ?? null,
      unitsPerDay,
      restockLeadTimeDays: dataset.context.inventoryRestockLeadTimeDays,
      lowStockThreshold: dataset.context.inventoryLowStockThreshold,
    });
    const currentPixel = pixelMetrics(
      dataset.storefrontByProduct.get(`${productId}:CURRENT`),
    );
    const comparisonPixel = pixelMetrics(
      dataset.storefrontByProduct.get(`${productId}:COMPARISON`),
    );
    const mappingRows = dataset.mappings.filter((row) => row.productId === productId);
    const exactConfidence =
      exactAds.length > 0 ? Math.min(...exactAds.map((mapping) => mapping.confidence)) : 0;
    const merchantConfirmed = exactAds.some((mapping) => mapping.merchantConfirmed);
    const mappingLimitations = [
      ...(dataset.accounts.length === 0 ? ['NO_SELECTED_ADVERTISING_ACCOUNT'] : []),
      ...(mappingRows.length === 0 ? ['NO_ACTIVE_PRODUCT_MAPPING'] : []),
      ...(!dataset.historyComplete ? ['INCOMPLETE_COMMERCE_HISTORY'] : []),
      ...(mappingRows.some(
        (row) => dataset.resolutions.get(row.adId)?.classification === 'AMBIGUOUS',
      )
        ? ['AMBIGUOUS_MAPPING_EXCLUDED']
        : []),
      ...(mappingRows.some(
        (row) => dataset.resolutions.get(row.adId)?.classification === 'SHARED',
      )
        ? ['SHARED_MAPPING_SPEND_UNALLOCATED']
        : []),
      ...(!currentMappingEvidenceComplete && exactAds.length > 0
        ? ['CURRENT_MAPPED_AD_EVIDENCE_INCOMPLETE']
        : []),
      ...(!comparisonMappingEvidenceComplete && exactAds.length > 0
        ? ['COMPARISON_MAPPED_AD_EVIDENCE_INCOMPLETE']
        : []),
    ];
    const confidence: Confidence =
      exactAds.length === 0 ||
      !currentMappingEvidenceComplete ||
      !currentCommerce.evidenceAvailable
        ? 'LOW'
        : merchantConfirmed &&
            currentCommerce.costCoverage !== null &&
            currentCommerce.costCoverage >= MIN_COST_COVERAGE
          ? 'HIGH'
          : exactConfidence >= MIN_AUTOMATIC_MAPPING_CONFIDENCE
            ? 'MEDIUM'
            : 'LOW';

    const current = {
      commerce: currentCommerce,
      advertising: currentAdvertising,
      storefront: currentPixel,
      inventory: {
        evidenceAvailable:
          dataset.context.inventoryIntelligenceMode === 'TRUSTED' && Boolean(inventory),
        available: inventory?.available ?? null,
        unitsPerDay,
        daysCover: inventoryView.daysCover,
        state: inventoryView.state,
      },
      intelligence: {
        contributionAfterAds: currentContributionAfterAds,
        unknownReasons: afterAdsReasons(currentCommerce),
        inventoryPressure:
          currentAdvertising.spend !== null && currentAdvertising.spend > 0
            ? inventoryView.state
            : 'NO_MAPPED_PAID_DEMAND',
        inefficientPaidDemand:
          currentContributionAfterAds !== null &&
          currentAdvertising.spend !== null &&
          currentAdvertising.spend > 0
            ? currentContributionAfterAds < 0
            : null,
        profitableDemand:
          currentContributionAfterAds !== null &&
          currentAdvertising.spend !== null &&
          currentAdvertising.spend > 0
            ? currentContributionAfterAds > 0
            : null,
        confidence,
        limitations: mappingLimitations,
      },
    };
    const comparison = {
      commerce: comparisonCommerce,
      advertising: comparisonAdvertising,
      storefront: comparisonPixel,
      intelligence: { contributionAfterAds: comparisonContributionAfterAds, unknownReasons: afterAdsReasons(comparisonCommerce) },
    };

    return {
      product: {
        id: product.id,
        shopifyProductId: product.shopifyProductId,
        title: product.title,
        status: product.status,
      },
      mapping: {
        confidence: exactConfidence,
        merchantConfirmed,
        exactMappedAdCount: exactAds.length,
        // How the mapped spend was mapped: direct product ad, catalog, or confirmed by the merchant.
        mappedSpendByMethod: {
          current: mappedSpendByMethod({ exactAdIds, mappings: mappingRows, adSpend: currentAdRows }),
          comparison: mappedSpendByMethod({ exactAdIds, mappings: mappingRows, adSpend: comparisonAdRows }),
        },
        limitations: mappingLimitations,
        evidence: mappingRows.map((row: UnifiedProductMappingRow) => ({
          provider: row.ad.account.provider,
          account: row.ad.account,
          mappingType: dataset.resolutions.get(row.adId)?.classification ?? 'AMBIGUOUS',
          granularity: row.granularity,
          source: row.source,
          confidence: row.confidence,
          evidence: row.evidence,
          validity: { from: row.validFrom, until: row.validUntil },
          merchantConfirmed: row.merchantConfirmed,
          ad: {
            id: row.ad.id,
            providerEntityId: row.ad.providerEntityId,
            name: row.ad.name,
            targetScope: row.ad.targetScope,
          },
          campaign: row.ad.campaign,
          group: row.ad.group,
        })),
      },
      current,
      comparison,
      change: {
        commerce: {
          netProductRevenue: percentChange(
            currentCommerce.netProductRevenue,
            comparisonCommerce.netProductRevenue,
          ),
          netUnits: percentChange(currentCommerce.netUnits, comparisonCommerce.netUnits),
          contributionBeforeAds: percentChange(
            currentCommerce.contributionBeforeAds,
            comparisonCommerce.contributionBeforeAds,
          ),
        },
        advertising: {
          spend: percentChange(currentAdvertising.spend, comparisonAdvertising.spend),
          impressions: percentChange(
            currentAdvertising.impressions,
            comparisonAdvertising.impressions,
          ),
          clicks: percentChange(currentAdvertising.clicks, comparisonAdvertising.clicks),
        },
        contributionAfterAds: percentChange(
          currentContributionAfterAds,
          comparisonContributionAfterAds,
        ),
      },
    };
  }

  private header(
    dataset: Awaited<ReturnType<UnifiedProductAdsService['load']>>,
    query: UnifiedAdvertisingRangeQuery,
  ) {
    return {
      schemaVersion: '2.0',
      filters: {
        provider: query.provider,
        accountId: query.accountId ?? null,
        currency: query.currency ?? null,
      },
      window: {
        current: {
          from: dataset.windows.current.fromDate,
          to: dataset.windows.current.toDate,
        },
        comparison: {
          from: dataset.windows.comparison.fromDate,
          to: dataset.windows.comparison.toDate,
        },
        days: dataset.windows.days,
      },
      currency: dataset.context.currencyCode,
      truthModel: {
        commerce: 'SHOPIFY',
        paidMedia: 'PROVIDER_REPORTED_ATTRIBUTION',
        storefront: 'STRIDE_PIXEL_FIRST_PARTY_OBSERVED',
      },
      mappingPolicy: {
        minimumAutomaticConfidence: MIN_AUTOMATIC_MAPPING_CONFIDENCE,
        merchantConfirmedOverridesAutomatic: true,
        exactSingleProductOnlyAffectsDirectEconomics: true,
        sharedAndAmbiguousSpendAllocated: false,
        pmaxSpendGuessedAcrossProducts: false,
      },
      methodology: {
        commerce: 'SHOPIFY_PRODUCT_ORDER_COHORT_NET_OF_LINKED_REFUNDS',
        directAdvertising: 'EXACT_CANONICAL_PRODUCT_MAPPING_SAME_STORE_CURRENCY_ONLY',
        totalAdvertising:
          'COMPLETE_SELECTED_ACCOUNT_CANONICAL_EVIDENCE_SAME_STORE_CURRENCY_ONLY',
        contributionAfterAds:
          'SHOPIFY_CONTRIBUTION_BEFORE_ADS_MINUS_EXACT_MAPPED_PAID_SPEND',
        profitLabel: 'CONTRIBUTION_AFTER_ADS_NOT_NET_PROFIT',
        pixel: 'FIRST_PARTY_OBSERVED_BEHAVIOR_NOT_CAUSAL_PROOF',
      },
    };
  }
}

export const unifiedProductAdsService = new UnifiedProductAdsService();
