import { AppError } from '../../../errors/app-error.js';
import { providerName } from '../../../lib/provider-names.js';
import { CommerceAnalyticsReadRepository } from '../../analytics-core/index.js';
import { CommerceAnalyticsService } from '../../analytics-core/index.js';
import { resolveAnalyticsWindows } from '../../../lib/store-dates.js';
import { percentChange } from '../../analytics-core/index.js';
import { AnalyticsRepository } from '../../analytics-core/index.js';
import {
  unifiedAdvertisingScopeService,
  type UnifiedAdvertisingScopeService,
} from '../scope/advertising-scope.service.js';
import type { UnifiedAdvertisingRangeQuery } from './advertising.schema.js';
import { unsupportedMetrics } from '../../advertising-store/index.js';
import { ratesKnownThrough } from './ad-currency.js';
import {
  UnifiedAdvertisingRepository,
  type UnifiedAdvertisingAccountRow,
  type UnifiedAdvertisingMetricRow,
  type UnifiedAdvertisingPeriod,
  type UnifiedAdvertisingProvider,
  type UnifiedProviderConnectionState,
} from './advertising.repository.js';

export type UnifiedEvidenceConfidence = 'LOW' | 'MEDIUM' | 'HIGH';
export type UnifiedDataQualityStatus = 'HEALTHY' | 'WARNING' | 'BLOCKED';

export interface UnifiedDataQualityItem {
  code: string;
  status: UnifiedDataQualityStatus;
  surface: string;
  message: string;
  provider?: UnifiedAdvertisingProvider;
  accountId?: string;
  metrics?: Record<string, unknown>;
}

export interface UnifiedAdvertisingMetrics {
  evidenceAvailable: boolean;
  sourceRows: number;
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  ctr: number | null;
  cpc: number | null;
  cpm: number | null;
  providerConversions: number | null;
  providerConversionValue: number | null;
  providerRoas: number | null;
  reach: null;
  latestSyncedAt: Date | null;
}

const PROVIDERS: UnifiedAdvertisingProvider[] = ['META', 'TIKTOK', 'GOOGLE_ADS'];
const STALE_SYNC_HOURS = 48;

function emptyMetrics(): UnifiedAdvertisingMetrics {
  return {
    evidenceAvailable: false,
    sourceRows: 0,
    spend: null,
    impressions: null,
    clicks: null,
    ctr: null,
    cpc: null,
    cpm: null,
    providerConversions: null,
    providerConversionValue: null,
    providerRoas: null,
    reach: null,
    latestSyncedAt: null,
  };
}

export function aggregateUnifiedAdvertisingMetrics(
  rows: UnifiedAdvertisingMetricRow[],
): UnifiedAdvertisingMetrics {
  if (rows.length === 0) return emptyMetrics();
  const spend = rows.reduce((sum, row) => sum + row.spend, 0);
  const impressions = rows.reduce((sum, row) => sum + row.impressions, 0);
  const clicks = rows.reduce((sum, row) => sum + row.clicks, 0);
  const conversionRows = rows.filter((row) => row.conversions !== null);
  const valueRows = rows.filter((row) => row.conversionValue !== null);
  const providerConversions =
    conversionRows.length > 0
      ? conversionRows.reduce((sum, row) => sum + (row.conversions ?? 0), 0)
      : null;
  const providerConversionValue =
    valueRows.length > 0
      ? valueRows.reduce((sum, row) => sum + (row.conversionValue ?? 0), 0)
      : null;
  const latestSyncedAt = rows.reduce<Date | null>(
    (latest, row) =>
      row.latestSyncedAt && (!latest || row.latestSyncedAt > latest) ? row.latestSyncedAt : latest,
    null,
  );
  return {
    evidenceAvailable: true,
    sourceRows: rows.reduce((sum, row) => sum + row.sourceRows, 0),
    spend,
    impressions,
    clicks,
    ctr: impressions > 0 ? clicks / impressions : null,
    cpc: clicks > 0 ? spend / clicks : null,
    cpm: impressions > 0 ? (spend / impressions) * 1000 : null,
    providerConversions,
    providerConversionValue,
    providerRoas:
      providerConversionValue !== null && spend > 0 ? providerConversionValue / spend : null,
    reach: null,
    latestSyncedAt,
  };
}

function metricChange(
  current: UnifiedAdvertisingMetrics,
  comparison: UnifiedAdvertisingMetrics,
) {
  return {
    spend: percentChange(current.spend, comparison.spend),
    impressions: percentChange(current.impressions, comparison.impressions),
    clicks: percentChange(current.clicks, comparison.clicks),
    ctr: percentChange(current.ctr, comparison.ctr),
    cpc: percentChange(current.cpc, comparison.cpc),
    cpm: percentChange(current.cpm, comparison.cpm),
    providerConversions: percentChange(
      current.providerConversions,
      comparison.providerConversions,
    ),
    providerConversionValue: percentChange(
      current.providerConversionValue,
      comparison.providerConversionValue,
    ),
    providerRoas: percentChange(current.providerRoas, comparison.providerRoas),
    reach: null,
  };
}

function ageHours(value: Date | null, now: Date): number | null {
  if (!value) return null;
  return Math.max(0, (now.getTime() - value.getTime()) / 3_600_000);
}

function confidence(
  items: UnifiedDataQualityItem[],
  comparisonRows: number,
): UnifiedEvidenceConfidence {
  if (items.some((item) => item.status === 'BLOCKED')) return 'LOW';
  if (items.some((item) => item.status === 'WARNING') || comparisonRows === 0) return 'MEDIUM';
  return 'HIGH';
}

/** One ad channel, when its daily spend was last read (null: never) and the first day that was read (null: not recorded). */
export interface AdChannelRead {
  provider: UnifiedAdvertisingProvider;
  connected: boolean;
  readAt: Date | null;
  readFrom: string | null;
  /** The other currencies its accounts spend in that are converted, and the last day a rate is out for all of them. Absent: none. */
  converted?: { currencies: string[]; through: string };
}

export class UnifiedAdvertisingService {
  private readonly commerce: CommerceAnalyticsService;

  constructor(
    private readonly repository: UnifiedAdvertisingRepository = new UnifiedAdvertisingRepository(),
    private readonly analyticsRepository: AnalyticsRepository = new AnalyticsRepository(),
    commerceReadRepository: CommerceAnalyticsReadRepository = new CommerceAnalyticsReadRepository(),
    private readonly scope: UnifiedAdvertisingScopeService = unifiedAdvertisingScopeService,
  ) {
    this.commerce = new CommerceAnalyticsService(analyticsRepository, commerceReadRepository);
  }

  async read(storeId: string, query: UnifiedAdvertisingRangeQuery, now = new Date()) {
    const store = await this.analyticsRepository.getStoreContext(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const windows = resolveAnalyticsWindows(
      { from: query.from, to: query.to, days: query.days },
      store.ianaTimezone,
      now,
    );
    const scoped = await this.scope.resolve({
      storeId,
      provider: query.provider,
      accountId: query.accountId,
      currency: query.currency,
    });
    const scopedAccounts = scoped.accounts;

    const [rows, counts, commerce, profitabilityBase] = await Promise.all([
      this.repository.metricRows({
        accounts: scopedAccounts,
        currentFrom: windows.current.metaFrom,
        currentTo: windows.current.metaTo,
        comparisonFrom: windows.comparison.metaFrom,
        comparisonTo: windows.comparison.metaTo,
      }),
      this.repository.entityCounts(scopedAccounts.map((account) => account.id)),
      this.commerce.summary(store, windows),
      this.commerce.profitabilityBase(store, windows),
    ]);

    const quality = this.dataQuality({
      states: scoped.states,
      allSelectedAccounts: scoped.allSelectedAccounts,
      scopedAccounts,
      rows,
      requestedProvider: query.provider,
      requestedCurrency: query.currency,
      now,
    });
    // Accounts in another currency count in the store currency when every one of their days can be converted, so the totals are the Money line.
    const foreign = scopedAccounts.filter((account) => account.currency !== null && account.currency !== store.currencyCode);
    const converted = foreign.length === 0 ? [] : await this.repository.convertedMetricRows(foreign, [
      { period: 'CURRENT', from: windows.current.metaFrom, to: windows.current.metaTo },
      { period: 'COMPARISON', from: windows.comparison.metaFrom, to: windows.comparison.metaTo },
    ], store.currencyCode);
    const inPeriod = (period: UnifiedAdvertisingPeriod) => new Set(rows.filter((row) => row.period === period).map((row) => row.accountId));
    const [seenNow, seenBefore] = [inPeriod('CURRENT'), inPeriod('COMPARISON')];
    const isConverted = (id: string) =>
      converted.some((row) => row.accountId === id) &&
      (!seenNow.has(id) || converted.some((row) => row.accountId === id && row.period === 'CURRENT')) &&
      (!seenBefore.has(id) || converted.some((row) => row.accountId === id && row.period === 'COMPARISON'));
    const convertedAccountIds = foreign.filter((account) => isConverted(account.id)).map((account) => account.id);
    const storeAccounts = scopedAccounts.map((account) => (convertedAccountIds.includes(account.id) ? { ...account, currency: store.currencyCode } : account));
    const storeRows = [...rows.filter((row) => !convertedAccountIds.includes(row.accountId)), ...converted.filter((row) => convertedAccountIds.includes(row.accountId))];
    const providerEvidence = this.providerEvidence(storeAccounts, storeRows);
    const accountEvidence = this.accountEvidence(scopedAccounts, rows);
    const blendedEconomics = this.blendedEconomics({
      storeCurrency: store.currencyCode,
      accounts: storeAccounts,
      rows: storeRows,
      commerce,
      profitabilityBase,
    });
    const comparisonRows = rows
      .filter((row) => row.period === 'COMPARISON')
      .reduce((sum, row) => sum + row.sourceRows, 0);

    return {
      schemaVersion: '2.0',
      truthModel: {
        commerce: 'SHOPIFY',
        paidMedia: 'PROVIDER_REPORTED_ATTRIBUTION',
        storefront: 'STRIDE_PIXEL_FIRST_PARTY_OBSERVED',
        intelligence: 'DETERMINISTIC',
      },
      filters: {
        provider: query.provider,
        accountId: query.accountId ?? null,
        currency: query.currency ?? null,
      },
      window: {
        current: { from: windows.current.fromDate, to: windows.current.toDate },
        comparison: { from: windows.comparison.fromDate, to: windows.comparison.toDate },
        days: windows.days,
      },
      accounts: scopedAccounts,
      /** Accounts in another currency whose numbers count in the store currency, at the rate of each day. */
      convertedAccountIds,
      counts,
      providerEvidence,
      accountEvidence,
      commerce,
      blendedEconomics,
      dataQuality: {
        confidence: confidence(quality, comparisonRows),
        items: quality,
      },
      capabilities: {
        reach: {
          available: false,
          reason:
            'Daily provider reach is non-additive; no trustworthy cross-period deduplication exists.',
        },
        providerAttribution: {
          canSumAsUniqueRevenue: false,
          reason: 'Provider conversion values are attribution evidence and are not Shopify revenue.',
        },
      },
      methodology: {
        paidMedia:
          'Canonical AdvertisingDailyMetric facts; Meta/TikTok use AD-level facts and Google uses ACCOUNT-level facts to avoid inventing PMax ads or double-counting hierarchy levels.',
        ctr: 'clicks / impressions',
        cpc: 'spend / clicks',
        cpm: 'spend / impressions * 1000',
        providerRoas: 'provider-attributed conversion value / provider spend',
        blendedMer: 'Shopify net order value / complete same-currency paid-media spend',
        adSpendRatio: 'complete same-currency paid-media spend / Shopify net order value',
        contributionAfterAdvertising:
          'Shopify contribution before ads - complete same-currency paid-media spend',
      },
    };
  }

  /**
   * Daily spend by channel for a store-local date range, in the store currency. Uses the same scope, accounts and
   * facts as `read`, so the totals match the Ads API for the same period. `blocked` is set when the plan needs the merchant
   * to pick an ad channel first; spend is then Unknown rather than zero. `syncedAt` is when the spend of every channel was last read, the oldest one:
   * a day after it has no row because it was not read yet, not because nothing was spent. Null when one was never read.
   * `channels` says it per channel. With `includeDisconnected` a channel that was disconnected keeps the spend it had.
   */
  async dailySpend(storeId: string, from: string, to: string, options: { includeDisconnected?: boolean } = {}) {
    const store = await this.analyticsRepository.getStoreContext(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const found = await this.spendAccounts(storeId, options.includeDisconnected ?? false);
    if ('blocked' in found) return { connectedProviders: [] as UnifiedAdvertisingProvider[], accountCount: 0, days: [], syncedAt: null, channels: [] as AdChannelRead[], blocked: found.blocked };
    const { connected, disconnected } = found;
    const [days, channels] = await Promise.all([
      this.repository.dailySpend([...connected, ...disconnected], new Date(`${from}T00:00:00.000Z`), new Date(`${to}T00:00:00.000Z`), store.currencyCode),
      this.channelReads(storeId, found, store.currencyCode),
    ]);
    const read = channels.filter((c) => c.connected).map((c) => c.readAt);
    return {
      connectedProviders: channels.filter((c) => c.connected).map((c) => c.provider),
      accountCount: connected.length,
      channels,
      days,
      syncedAt: read.length === 0 || read.some((at) => at === null) ? null : new Date(Math.min(...read.map((at) => at!.getTime()))),
      blocked: null as string | null,
    };
  }

  /** The ad channels of a store, disconnected ones with spend on record too, and when each was last read. None when the plan blocks the read. */
  async adChannels(storeId: string): Promise<{ channels: AdChannelRead[]; timeZone: string; disconnectedAccounts: Array<{ id: string; provider: UnifiedAdvertisingProvider }> }> {
    const store = await this.analyticsRepository.getStoreContext(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const found = await this.spendAccounts(storeId, true);
    const channels = 'blocked' in found ? [] : await this.channelReads(storeId, found, store.currencyCode);
    return { channels, timeZone: store.ianaTimezone, disconnectedAccounts: 'blocked' in found ? [] : found.disconnected.map(({ id, provider }) => ({ id, provider })) };
  }

  private async spendAccounts(storeId: string, includeDisconnected: boolean): Promise<{ blocked: string } | { connected: UnifiedAdvertisingAccountRow[]; disconnected: UnifiedAdvertisingAccountRow[] }> {
    let scoped;
    try {
      scoped = await this.scope.resolve({ storeId, provider: 'ALL' });
    } catch (error) {
      if (error instanceof AppError) return { blocked: error.code ?? 'ADVERTISING_BLOCKED' };
      throw error;
    }
    const { accounts, states } = scoped;
    const disconnected = includeDisconnected
      ? (await Promise.all(states.filter((s) => s.status === 'DISCONNECTED' && !accounts.some((a) => a.provider === s.provider)).map((s) => this.repository.accountsWithSpend(storeId, s.provider)))).flat()
      : [];
    return { connected: accounts, disconnected };
  }

  private async channelReads(storeId: string, accounts: Record<'connected' | 'disconnected', ReadonlyArray<{ provider: UnifiedAdvertisingProvider; currency: string | null }>>, storeCurrency: string): Promise<AdChannelRead[]> {
    const channels = (['connected', 'disconnected'] as const).flatMap((key) => [...new Set(accounts[key].map((a) => a.provider))].map((provider) => ({ provider, connected: key === 'connected' })));
    const providers = channels.map((c) => c.provider);
    const [readAt, readFrom] = await Promise.all([this.repository.spendReadAt(storeId, providers), this.repository.spendReadFrom(storeId, providers)]);
    const all = [...accounts.connected, ...accounts.disconnected];
    const converted = await Promise.all(
      channels.map(async ({ provider }) => {
        const currencies = [...new Set(all.flatMap((a) => (a.provider === provider && a.currency !== null && a.currency !== storeCurrency ? [a.currency] : [])))].sort();
        const known = (await Promise.all(currencies.map(async (currency) => ({ currency, through: await ratesKnownThrough(currency, storeCurrency) })))).filter((c): c is { currency: string; through: string } => c.through !== null);
        return known.length > 0 ? { converted: { currencies: known.map((c) => c.currency), through: known.map((c) => c.through).sort()[0]! } } : {};
      }),
    );
    return channels.map((c, i) => ({ ...c, readAt: readAt[i] ?? null, readFrom: readFrom[i] ?? null, ...converted[i] }));
  }

  private providerEvidence(
    accounts: UnifiedAdvertisingAccountRow[],
    rows: UnifiedAdvertisingMetricRow[],
  ) {
    const values: Array<{
      provider: UnifiedAdvertisingProvider;
      currency: string | null;
      accountIds: string[];
      current: UnifiedAdvertisingMetrics;
      comparison: UnifiedAdvertisingMetrics;
      change: ReturnType<typeof metricChange>;
    }> = [];
    for (const provider of PROVIDERS) {
      const providerAccounts = accounts.filter((account) => account.provider === provider);
      if (providerAccounts.length === 0) continue;
      const accountIds = new Set(providerAccounts.map((account) => account.id));
      const currencies = new Set<string | null>([
        ...providerAccounts.map((account) => account.currency),
        ...rows.filter((row) => accountIds.has(row.accountId)).map((row) => row.currency),
      ]);
      for (const currency of currencies) {
        const current = aggregateUnifiedAdvertisingMetrics(
          rows.filter(
            (row) =>
              row.period === 'CURRENT' &&
              accountIds.has(row.accountId) &&
              row.currency === currency,
          ),
        );
        const comparison = aggregateUnifiedAdvertisingMetrics(
          rows.filter(
            (row) =>
              row.period === 'COMPARISON' &&
              accountIds.has(row.accountId) &&
              row.currency === currency,
          ),
        );
        values.push({
          provider,
          currency,
          accountIds: providerAccounts.map((account) => account.id),
          current,
          comparison,
          change: metricChange(current, comparison),
        });
      }
    }
    return values;
  }

  private accountEvidence(
    accounts: UnifiedAdvertisingAccountRow[],
    rows: UnifiedAdvertisingMetricRow[],
  ) {
    return accounts.map((account) => {
      const current = aggregateUnifiedAdvertisingMetrics(
        rows.filter(
          (row) =>
            row.accountId === account.id &&
            row.period === 'CURRENT' &&
            row.currency === account.currency,
        ),
      );
      const comparison = aggregateUnifiedAdvertisingMetrics(
        rows.filter(
          (row) =>
            row.accountId === account.id &&
            row.period === 'COMPARISON' &&
            row.currency === account.currency,
        ),
      );
      return {
        account,
        current,
        comparison,
        change: metricChange(current, comparison),
      };
    });
  }

  private blendedEconomics(input: {
    storeCurrency: string;
    accounts: UnifiedAdvertisingAccountRow[];
    rows: UnifiedAdvertisingMetricRow[];
    commerce: Awaited<ReturnType<CommerceAnalyticsService['summary']>>;
    profitabilityBase: Awaited<ReturnType<CommerceAnalyticsService['profitabilityBase']>>;
  }) {
    const compatibleAccounts = input.accounts.filter(
      (account) => account.currency === input.storeCurrency,
    );
    const period = (name: UnifiedAdvertisingPeriod) => {
      const periodRows = input.rows.filter(
        (row) => row.period === name && row.currency === input.storeCurrency,
      );
      const rowAccountIds = new Set(periodRows.map((row) => row.accountId));
      const missingAccountIds = compatibleAccounts
        .filter((account) => !rowAccountIds.has(account.id))
        .map((account) => account.id);
      const evidenceAvailable =
        compatibleAccounts.length > 0 && missingAccountIds.length === 0;
      const metrics = aggregateUnifiedAdvertisingMetrics(periodRows);
      return {
        evidenceAvailable,
        missingAccountIds,
        spend: evidenceAvailable ? metrics.spend : null,
      };
    };
    const currentSpend = period('CURRENT');
    const comparisonSpend = period('COMPARISON');
    const economics = (
      spendEvidence: ReturnType<typeof period>,
      commerceValue: typeof input.commerce.current,
      profitability: typeof input.profitabilityBase.current,
    ) => {
      const spend = spendEvidence.spend;
      return {
        compatiblePaidSpend: spend,
        mer:
          spendEvidence.evidenceAvailable && spend !== null && spend > 0 && commerceValue.netSales !== null
            ? commerceValue.netSales / spend
            : null,
        adSpendRatio:
          spendEvidence.evidenceAvailable && spend !== null && commerceValue.netSales !== null && commerceValue.netSales > 0
            ? spend / commerceValue.netSales
            : null,
        contributionBeforeAdvertising: profitability.contributionBeforeAds,
        contributionAfterAdvertising:
          spendEvidence.evidenceAvailable &&
          spend !== null &&
          profitability.contributionBeforeAds !== null
            ? profitability.contributionBeforeAds - spend
            : null,
        evidenceAvailable: spendEvidence.evidenceAvailable,
        missingAccountIds: spendEvidence.missingAccountIds,
      };
    };
    const current = economics(currentSpend, input.commerce.current, input.profitabilityBase.current);
    const comparison = economics(
      comparisonSpend,
      input.commerce.comparison,
      input.profitabilityBase.comparison,
    );
    return {
      currency: input.storeCurrency,
      current,
      comparison,
      change: {
        compatiblePaidSpend: percentChange(
          current.compatiblePaidSpend,
          comparison.compatiblePaidSpend,
        ),
        mer: percentChange(current.mer, comparison.mer),
        adSpendRatio: percentChange(current.adSpendRatio, comparison.adSpendRatio),
        contributionAfterAdvertising: percentChange(
          current.contributionAfterAdvertising,
          comparison.contributionAfterAdvertising,
        ),
      },
    };
  }

  private dataQuality(input: {
    states: UnifiedProviderConnectionState[];
    allSelectedAccounts: UnifiedAdvertisingAccountRow[];
    scopedAccounts: UnifiedAdvertisingAccountRow[];
    rows: UnifiedAdvertisingMetricRow[];
    requestedProvider: string;
    requestedCurrency?: string;
    now: Date;
  }): UnifiedDataQualityItem[] {
    const items: UnifiedDataQualityItem[] = [];
    const consideredStates = input.states.filter(
      (state) => input.requestedProvider === 'ALL' || state.provider === input.requestedProvider,
    );
    for (const state of consideredStates) {
      if (
        state.status === null ||
        state.status === 'DISCONNECTED' ||
        state.status === 'UNINSTALLED'
      ) {
        // An unconnected optional channel is not a store-health problem. Keep the
        // explanation when a merchant explicitly inspects that provider, though.
        if (input.requestedProvider === 'ALL') continue;
        items.push({
          code: 'PROVIDER_DISCONNECTED',
          status: 'WARNING',
          surface: 'PAID_MEDIA',
          provider: state.provider,
          message: `${providerName(state.provider)} is not connected, so nothing from it is included.`,
        });
        continue;
      }
      if (state.status !== 'ACTIVE') {
        items.push({
          code: 'PROVIDER_CONNECTION_BLOCKED',
          status: 'BLOCKED',
          surface: 'PAID_MEDIA',
          provider: state.provider,
          message: `The ${providerName(state.provider)} connection does not work right now. Reconnect it to bring its data back.`,
        });
      }
      if (state.selectedExternalIds.length === 0) {
        items.push({
          code: 'ACCOUNT_NOT_SELECTED',
          status: 'WARNING',
          surface: 'PAID_MEDIA',
          provider: state.provider,
          message: `No ${providerName(state.provider)} ad account is chosen yet.`,
        });
      }
      const age = ageHours(state.lastSyncedAt, input.now);
      if (age !== null && age > STALE_SYNC_HOURS) {
        items.push({
          code: 'STALE_SYNC',
          status: 'WARNING',
          surface: 'PAID_MEDIA',
          provider: state.provider,
          message: `${providerName(state.provider)} has not synced recently, so its numbers may be behind.`,
          metrics: { ageHours: age, thresholdHours: STALE_SYNC_HOURS },
        });
      }
      if (state.lastSyncStatus === 'PARTIAL' || state.lastSyncStatus === 'FAILED') {
        items.push({
          code: state.lastSyncStatus === 'PARTIAL' ? 'PARTIAL_SYNC' : 'FAILED_SYNC',
          status: state.lastSyncStatus === 'FAILED' ? 'BLOCKED' : 'WARNING',
          surface: 'PAID_MEDIA',
          provider: state.provider,
          message: state.lastSyncStatus === 'FAILED' ? `The last ${providerName(state.provider)} sync failed.` : `The last ${providerName(state.provider)} sync read only part of the data.`,
        });
      }
      const canonicalExternalIds = new Set(
        input.allSelectedAccounts
          .filter((account) => account.provider === state.provider)
          .map((account) => account.providerEntityId),
      );
      const missingCanonicalAccounts = state.selectedExternalIds.filter(
        (externalId) => !canonicalExternalIds.has(externalId),
      );
      if (missingCanonicalAccounts.length > 0) {
        items.push({
          code: 'SELECTED_ACCOUNT_EVIDENCE_MISSING',
          status: 'BLOCKED',
          surface: 'PAID_MEDIA',
          provider: state.provider,
          message: `A chosen ${providerName(state.provider)} ad account has not been read yet.`,
          metrics: { selectedExternalIds: missingCanonicalAccounts },
        });
      }
    }

    if (input.requestedCurrency && input.scopedAccounts.length === 0) {
      items.push({
        code: 'CURRENCY_MISMATCH',
        status: 'WARNING',
        surface: 'PAID_MEDIA',
        message: `No selected advertising account uses ${input.requestedCurrency}.`,
      });
    }
    for (const account of input.scopedAccounts) {
      for (const period of ['CURRENT', 'COMPARISON'] as const) {
        if (!input.rows.some((row) => row.accountId === account.id && row.period === period)) {
          items.push({
            code: 'MISSING_PAID_MEDIA_EVIDENCE',
            status: period === 'CURRENT' ? 'BLOCKED' : 'WARNING',
            surface: 'PAID_MEDIA',
            provider: account.provider,
            accountId: account.id,
            message: `The ad platform sent no numbers for ${period === 'CURRENT' ? 'these days' : 'the days before'}, so they are Unknown, not zero.`,
          });
        }
      }
      if (!account.currency) {
        items.push({
          code: 'MISSING_ACCOUNT_CURRENCY',
          status: 'BLOCKED',
          surface: 'BLENDED_ECONOMICS',
          provider: account.provider,
          accountId: account.id,
          message: 'The currency of this ad account is not known, so its spend is left out of the store’s totals.',
        });
      }
    }
    // A metric a selected provider does not report is Unknown for that provider, never 0. Say so
    // once per provider so the advisor and merchant can see which comparisons are not being made.
    for (const provider of new Set(input.scopedAccounts.map((account) => account.provider))) {
      for (const gap of unsupportedMetrics(provider)) {
        if (gap.metric === 'reach') continue; // covered by UNAVAILABLE_REACH below
        items.push({
          code: 'METRIC_UNAVAILABLE',
          status: 'WARNING',
          surface: 'PAID_MEDIA',
          provider,
          message: `${gap.reason}${gap.consequence ? ` ${gap.consequence}` : ''}`,
          metrics: { metric: gap.metric },
        });
      }
    }
    items.push({
      code: 'UNAVAILABLE_REACH',
      status: 'WARNING',
      surface: 'PAID_MEDIA',
      message:
        'The number of different people reached is known per day only. Adding the days up would count the same person more than once.',
    });
    return items;
  }
}

export const unifiedAdvertisingService = new UnifiedAdvertisingService();
