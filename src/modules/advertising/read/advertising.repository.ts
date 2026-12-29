import type { Prisma } from '../../../generated/prisma/client.js';
import { env } from '../../../config/env.js';
import { addDateDays } from '../../../lib/store-dates.js';
import { AD_PROVIDERS, AD_REFRESH_LOOKBACK_DAYS, FULL_AD_HISTORY_DAYS, FULL_AD_READ } from '../../ad-connections/index.js';
import { prisma } from '../../../lib/prisma.js';
import { inStoreCurrency } from './ad-currency.js';
import { anySelectedAccountsSelect, selectedAccountIdsOf } from '../../ad-connections/index.js';

export type UnifiedAdvertisingProvider = 'META' | 'TIKTOK' | 'GOOGLE_ADS';
export type UnifiedAdvertisingPeriod = 'CURRENT' | 'COMPARISON';

export interface UnifiedProviderConnectionState {
  provider: UnifiedAdvertisingProvider;
  status: string | null;
  selectedExternalIds: string[];
  lastSyncedAt: Date | null;
  lastSyncStatus: string | null;
}

export interface UnifiedAdvertisingAccountRow {
  id: string;
  provider: UnifiedAdvertisingProvider;
  providerEntityId: string;
  name: string;
  status: string | null;
  currency: string | null;
  timezone: string | null;
  lastSyncedAt: Date | null;
}

export interface UnifiedAdvertisingMetricRow {
  period: UnifiedAdvertisingPeriod;
  accountId: string;
  currency: string | null;
  sourceRows: number;
  conversionRows: number;
  conversionValueRows: number;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number | null;
  conversionValue: number | null;
  latestSyncedAt: Date | null;
}

function decimal(value: Prisma.Decimal | null | undefined): number | null {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function integer(value: bigint | number | null | undefined): number {
  if (value == null) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export class UnifiedAdvertisingRepository {
  async connectionStates(storeId: string): Promise<UnifiedProviderConnectionState[]> {
    const connections = await prisma.adConnection.findMany({
      where: { storeId },
      select: {
        id: true,
        provider: true,
        status: true,
        ...anySelectedAccountsSelect,
        lastSyncedAt: true,
        lastSyncStatus: true,
      },
    });

    // A channel that records its own last sync status (Google Ads) reports it directly; the others
    // report the outcome of their most recent sync run.
    const states = await Promise.all(
      AD_PROVIDERS.map(async (provider): Promise<UnifiedProviderConnectionState> => {
        const connection = connections.find((candidate) => candidate.provider === provider);
        const latestRun =
          connection && !connection.lastSyncStatus
            ? await prisma.syncRun.findFirst({
                where: { adConnectionId: connection.id },
                select: { status: true },
                orderBy: { createdAt: 'desc' },
              })
            : null;
        return {
          provider,
          status: connection?.status ?? null,
          selectedExternalIds: selectedAccountIdsOf(connection),
          lastSyncedAt: connection?.lastSyncedAt ?? null,
          lastSyncStatus: connection?.lastSyncStatus ?? latestRun?.status ?? null,
        };
      }),
    );
    return states;
  }

  /**
   * When each channel's daily spend was last read in full. Meta and TikTok move the connection's own `lastSyncedAt` after reading
   * only the campaign list too, so for them it is the last insights run that succeeded, by its start: what was spent after that
   * was not read. Google Ads writes its metrics in the same run, and moves the connection's date only when all of it succeeded.
   */
  async spendReadAt(storeId: string, providers: readonly UnifiedAdvertisingProvider[]): Promise<Array<Date | null>> {
    return Promise.all(
      providers.map(async (provider) => {
        if (provider === 'GOOGLE_ADS') return (await prisma.adConnection.findFirst({ where: { storeId, provider }, select: { lastSyncedAt: true } }))?.lastSyncedAt ?? null;
        const run = await prisma.syncRun.findFirst({
          where: { provider, resourceType: 'AdInsightsDaily', status: 'SUCCEEDED', adConnection: { is: { storeId, provider } } },
          orderBy: { createdAt: 'desc' },
          select: { startedAt: true, finishedAt: true },
        });
        return run?.startedAt ?? run?.finishedAt ?? null;
      }),
    );
  }

  /**
   * The first day whose ad spend was read, by channel. A day without a row before it was never asked for, so its spend is not
   * known. The earliest of the first spend on record and how far back the runs that succeeded reached: Meta's first run reads
   * its whole history, TikTok and Google Ads say in the run whether it was the full read. Null: no spend and no run on record.
   */
  async spendReadFrom(storeId: string, providers: readonly UnifiedAdvertisingProvider[]): Promise<Array<string | null>> {
    return Promise.all(
      providers.map(async (provider) => {
        const firstRun = (mode?: string) =>
          prisma.syncRun.findFirst({
            where: { provider, resourceType: provider === 'GOOGLE_ADS' ? 'AdSync' : 'AdInsightsDaily', status: 'SUCCEEDED', ...(mode ? { mode } : {}), adConnection: { is: { storeId, provider } } },
            orderBy: { createdAt: 'asc' },
            select: { createdAt: true },
          });
        const [firstDay, any, full] = await Promise.all([
          prisma.advertisingDailyMetric.findFirst({ where: { account: { storeId, provider } }, orderBy: { date: 'asc' }, select: { date: true } }),
          firstRun(),
          provider === 'META' ? null : firstRun(FULL_AD_READ),
        ]);
        const reach = (run: { createdAt: Date } | null, days: number) => (run ? [addDateDays(run.createdAt.toISOString().slice(0, 10), -(days - 1))] : []);
        const days = [
          ...(firstDay ? [firstDay.date.toISOString().slice(0, 10)] : []),
          ...reach(any, provider === 'META' ? env.META_INITIAL_LOOKBACK_DAYS : AD_REFRESH_LOOKBACK_DAYS),
          ...reach(full, FULL_AD_HISTORY_DAYS),
        ];
        return days.sort()[0] ?? null;
      }),
    );
  }

  /** The accounts of a disconnected channel that have spend on record. Disconnecting clears the selection, not what was spent. */
  accountsWithSpend(storeId: string, provider: UnifiedAdvertisingProvider): Promise<UnifiedAdvertisingAccountRow[]> {
    return prisma.advertisingAccount.findMany({
      where: { storeId, provider, metrics: { some: {} } },
      select: { id: true, provider: true, providerEntityId: true, name: true, status: true, currency: true, timezone: true, lastSyncedAt: true },
      orderBy: { id: 'asc' },
    }) as Promise<UnifiedAdvertisingAccountRow[]>;
  }

  async selectedAccounts(
    storeId: string,
    states: UnifiedProviderConnectionState[],
  ): Promise<UnifiedAdvertisingAccountRow[]> {
    const providerFilters = states
      .filter((state) => state.selectedExternalIds.length > 0)
      .map((state) => ({
        provider: state.provider,
        providerEntityId: { in: state.selectedExternalIds },
      }));
    if (providerFilters.length === 0) return [];

    return prisma.advertisingAccount.findMany({
      where: { storeId, OR: providerFilters },
      select: {
        id: true,
        provider: true,
        providerEntityId: true,
        name: true,
        status: true,
        currency: true,
        timezone: true,
        lastSyncedAt: true,
      },
      orderBy: [{ provider: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    }) as Promise<UnifiedAdvertisingAccountRow[]>;
  }

  async metricRows(input: {
    accounts: UnifiedAdvertisingAccountRow[];
    currentFrom: Date;
    currentTo: Date;
    comparisonFrom: Date;
    comparisonTo: Date;
  }): Promise<UnifiedAdvertisingMetricRow[]> {
    const periods: Array<{
      period: UnifiedAdvertisingPeriod;
      from: Date;
      to: Date;
    }> = [
      { period: 'CURRENT', from: input.currentFrom, to: input.currentTo },
      { period: 'COMPARISON', from: input.comparisonFrom, to: input.comparisonTo },
    ];
    const providers: UnifiedAdvertisingProvider[] = ['META', 'TIKTOK', 'GOOGLE_ADS'];
    const rows = await Promise.all(
      periods.flatMap(({ period, from, to }) =>
        providers.map(async (provider) => {
          const accountIds = input.accounts
            .filter((account) => account.provider === provider)
            .map((account) => account.id);
          if (accountIds.length === 0) return [] as UnifiedAdvertisingMetricRow[];

          // Meta/TikTok canonical reads are normalized at AD level. Google also writes ACCOUNT
          // facts because Performance Max can truthfully have no ad entity. Reading one level per
          // provider avoids double-counting the same provider fact at multiple hierarchy levels.
          const level = provider === 'GOOGLE_ADS' ? 'ACCOUNT' : 'AD';
          const grouped = await prisma.advertisingDailyMetric.groupBy({
            by: ['accountId', 'currency'],
            where: {
              accountId: { in: accountIds },
              level,
              date: { gte: from, lte: to },
            },
            _count: { _all: true, conversions: true, conversionValue: true },
            _sum: {
              spend: true,
              impressions: true,
              clicks: true,
              conversions: true,
              conversionValue: true,
            },
            _max: { syncedAt: true },
          });

          // Prisma SUM ignores nulls. If one account has only partial attribution coverage, a
          // provider/currency total must not silently look complete. Conservatively fail that
          // provider/currency metric closed while keeping spend/delivery evidence available.
          const incompleteConversionCurrencies = new Set(
            grouped
              .filter((row) => row._count.conversions !== row._count._all)
              .map((row) => row.currency),
          );
          const incompleteValueCurrencies = new Set(
            grouped
              .filter((row) => row._count.conversionValue !== row._count._all)
              .map((row) => row.currency),
          );

          return grouped.map((row) => ({
            period,
            accountId: row.accountId,
            currency: row.currency,
            sourceRows: row._count._all,
            conversionRows: row._count.conversions,
            conversionValueRows: row._count.conversionValue,
            spend: decimal(row._sum.spend) ?? 0,
            impressions: integer(row._sum.impressions),
            clicks: integer(row._sum.clicks),
            conversions: incompleteConversionCurrencies.has(row.currency)
              ? null
              : decimal(row._sum.conversions),
            conversionValue: incompleteValueCurrencies.has(row.currency)
              ? null
              : decimal(row._sum.conversionValue),
            latestSyncedAt: row._max.syncedAt,
          }));
        }),
      ),
    );
    return rows.flat();
  }

  /**
   * Daily spend per provider for the selected accounts, read at the same level as `metricRows` (AD for Meta and TikTok,
   * ACCOUNT for Google) so it matches the Ads API totals. Spend in another currency counts at the rate of its day; without a rate
   * it is counted as unavailable, not summed.
   */
  async dailySpend(accounts: UnifiedAdvertisingAccountRow[], from: Date, to: Date, storeCurrency: string) {
    const out = new Map<string, { date: string; provider: UnifiedAdvertisingProvider; amount: number; unavailable: number }>();
    for (const provider of ['META', 'TIKTOK', 'GOOGLE_ADS'] as const) {
      const accountIds = accounts.filter((account) => account.provider === provider).map((account) => account.id);
      if (accountIds.length === 0) continue;
      const level = provider === 'GOOGLE_ADS' ? 'ACCOUNT' : 'AD';
      const grouped = await prisma.advertisingDailyMetric.groupBy({
        by: ['accountId', 'currency', 'date'],
        where: { accountId: { in: accountIds }, level, date: { gte: from, lte: to } },
        _sum: { spend: true },
      });
      const rows = await inStoreCurrency(grouped.map((row) => ({ date: row.date.toISOString().slice(0, 10), currency: row.currency, spend: decimal(row._sum.spend) ?? 0 })), storeCurrency);
      for (const { date, currency, spend } of rows) {
        const key = `${provider}|${date}`;
        const entry = out.get(key) ?? { date, provider, amount: 0, unavailable: 0 };
        if (currency === storeCurrency) entry.amount += spend;
        else entry.unavailable += 1;
        out.set(key, entry);
      }
    }
    return [...out.values()];
  }

  /**
   * `metricRows` of accounts in another currency, in the store currency. Read per day, because each day has its own rate. An account with
   * a day that cannot be converted is absent for that period: a part of its spend would read as all of it.
   */
  async convertedMetricRows(accounts: UnifiedAdvertisingAccountRow[], periods: ReadonlyArray<{ period: UnifiedAdvertisingPeriod; from: Date; to: Date }>, storeCurrency: string): Promise<UnifiedAdvertisingMetricRow[]> {
    if (accounts.length === 0) return [];
    const ids = (google: boolean) => accounts.filter((account) => (account.provider === 'GOOGLE_ADS') === google).map((account) => account.id);
    const out: UnifiedAdvertisingMetricRow[] = [];
    for (const { period, from, to } of periods) {
      const grouped = await prisma.advertisingDailyMetric.groupBy({
        by: ['accountId', 'currency', 'date'],
        where: { date: { gte: from, lte: to }, OR: [{ accountId: { in: ids(false) }, level: 'AD' }, { accountId: { in: ids(true) }, level: 'ACCOUNT' }] },
        _count: { _all: true, conversions: true, conversionValue: true },
        _sum: { spend: true, impressions: true, clicks: true, conversions: true, conversionValue: true },
        _max: { syncedAt: true },
      });
      const rows = await inStoreCurrency(grouped.map((row) => ({ ...row, date: row.date.toISOString().slice(0, 10), spend: decimal(row._sum.spend) ?? 0, conversionValue: decimal(row._sum.conversionValue) })), storeCurrency);
      for (const { id } of accounts) {
        const own = rows.filter((row) => row.accountId === id);
        if (own.length === 0 || own.some((row) => row.currency !== storeCurrency)) continue;
        const total = (pick: (row: (typeof own)[number]) => number) => own.reduce((sum, row) => sum + pick(row), 0);
        const sourceRows = total((row) => row._count._all);
        const conversionRows = total((row) => row._count.conversions);
        const conversionValueRows = total((row) => row._count.conversionValue);
        out.push({
          period, accountId: id, currency: storeCurrency, sourceRows, conversionRows, conversionValueRows,
          spend: total((row) => row.spend),
          impressions: total((row) => integer(row._sum.impressions)),
          clicks: total((row) => integer(row._sum.clicks)),
          conversions: conversionRows === sourceRows ? total((row) => decimal(row._sum.conversions) ?? 0) : null,
          conversionValue: conversionValueRows === sourceRows ? total((row) => row.conversionValue ?? 0) : null,
          latestSyncedAt: own.reduce<Date | null>((latest, { _max: { syncedAt } }) => (syncedAt && (!latest || syncedAt > latest) ? syncedAt : latest), null),
        });
      }
    }
    return out;
  }

  async entityCounts(accountIds: string[]) {
    if (accountIds.length === 0) {
      return { campaigns: 0, groups: 0, ads: 0, creatives: 0 };
    }
    const [campaigns, groups, ads, creatives] = await Promise.all([
      prisma.advertisingCampaign.count({
        where: { accountId: { in: accountIds }, deletedAt: null },
      }),
      prisma.advertisingGroup.count({
        where: { accountId: { in: accountIds }, deletedAt: null },
      }),
      prisma.advertisingAd.count({
        where: { accountId: { in: accountIds }, deletedAt: null },
      }),
      prisma.advertisingCreative.count({
        where: { accountId: { in: accountIds }, deletedAt: null },
      }),
    ]);
    return { campaigns, groups, ads, creatives };
  }
}
