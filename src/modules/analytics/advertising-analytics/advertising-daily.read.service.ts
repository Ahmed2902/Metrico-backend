import { AppError } from '../../../errors/app-error.js';
import {
  advertisingDailyReadRepository,
  type AdvertisingDailyReadRepository,
} from './advertising-daily.read.repository.js';
import { inStoreCurrency, unifiedAdvertisingScopeService } from '../../advertising/index.js';
import type { UnifiedAdvertisingDailyQuery } from '../../advertising/index.js';
import type { UnifiedAdvertisingProvider } from '../../advertising/index.js';
import { resolveAnalyticsWindows } from '../../../lib/store-dates.js';
import { windowResponse } from '../../analytics-core/index.js';

function numeric(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

type DailyPoint = {
  provider?: UnifiedAdvertisingProvider;
  date: string;
  currency: string;
  spend: number;
  purchaseValue: number | null;
  purchases: number | null;
  impressions: number;
  clicks: number;
};

type DailyRow = {
  provider: UnifiedAdvertisingProvider;
  date: string;
  currency: string;
  spend: number;
  /** Null: not every fact of the day has it. */
  conversionValue: number | null;
  purchases: number | null;
  impressions: number;
  clicks: number;
};

/** One point per day and currency, and per provider when split. A part that is not known makes the whole not known. */
function pointsOf(rows: readonly DailyRow[], split: boolean): DailyPoint[] {
  const grouped = new Map<string, DailyPoint>();
  const plus = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
  for (const row of rows) {
    const key = split ? `${row.provider}:${row.date}:${row.currency}` : `${row.date}:${row.currency}`;
    const point = grouped.get(key) ?? {
      ...(split ? { provider: row.provider } : {}),
      date: row.date,
      currency: row.currency,
      spend: 0,
      purchaseValue: 0,
      purchases: 0,
      impressions: 0,
      clicks: 0,
    };
    point.spend += row.spend;
    point.impressions += row.impressions;
    point.clicks += row.clicks;
    point.purchaseValue = plus(point.purchaseValue, row.conversionValue);
    point.purchases = plus(point.purchases, row.purchases);
    grouped.set(key, point);
  }
  return [...grouped.values()].sort(
    (left, right) =>
      left.date.localeCompare(right.date) ||
      (left.provider ?? '').localeCompare(right.provider ?? '') ||
      left.currency.localeCompare(right.currency),
  );
}

export class AdvertisingDailyReadService {
  constructor(
    private readonly repository: AdvertisingDailyReadRepository = advertisingDailyReadRepository,
    private readonly convert: typeof inStoreCurrency = inStoreCurrency,
  ) {}

  async read(storeId: string, query: UnifiedAdvertisingDailyQuery, now = new Date()) {
    const store = await this.repository.findStore(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');

    const windows = resolveAnalyticsWindows(query, store.ianaTimezone, now);
    const scope = await unifiedAdvertisingScopeService.resolve({
      storeId,
      provider: query.provider,
      accountId: query.accountId,
      currency: query.currency,
    });
    const daily: DailyRow[] = [];
    const split = query.breakdown === 'provider';

    const providers: UnifiedAdvertisingProvider[] = ['META', 'TIKTOK', 'GOOGLE_ADS'];
    for (const provider of providers) {
      const accounts = scope.accounts.filter((account) => account.provider === provider);
      if (accounts.length === 0) continue;
      const rows = await this.repository.groupDailyMetrics({
        provider,
        accountIds: accounts.map((account) => account.id),
        query,
        fromDate: windows.current.fromDate,
        toDate: windows.current.toDate,
      });

      for (const row of rows) {
        const accountCurrencies = [
          ...new Set(
            accounts
              .map((account) => account.currency)
              .filter((value): value is string => Boolean(value)),
          ),
        ];
        const currency =
          row.currency ??
          query.currency ??
          (accountCurrencies.length === 1 ? accountCurrencies[0]! : 'UNKNOWN');
        daily.push({
          provider,
          date: row.date.toISOString().slice(0, 10),
          currency,
          spend: numeric(row._sum.spend),
          conversionValue: row._count.conversionValue === row._count._all ? numeric(row._sum.conversionValue) : null,
          purchases: row._count.conversions === row._count._all ? numeric(row._sum.conversions) : null,
          impressions: numeric(row._sum.impressions),
          clicks: numeric(row._sum.clicks),
        });
      }
    }

    return {
      window: windowResponse(windows),
      provider: query.provider,
      accounts: scope.accounts.map((account) => ({
        id: account.id,
        provider: account.provider,
        providerEntityId: account.providerEntityId,
        name: account.name,
        currency: account.currency,
      })),
      points: pointsOf(daily, split),
      converted: await this.inOneCurrency(daily, split, store.currencyCode, now),
      methodology: 'CANONICAL_PROVIDER_DAILY_FACTS_NO_CURRENCY_CONVERSION',
    };
  }

  /**
   * The same days in the store currency, at the rate of each day, as the cards and Money count them. Null when every day is in the
   * store currency already. `leftOut` names the currencies with spend that has no rate, and `UNKNOWN` for spend without a currency: it is not in the points.
   */
  private async inOneCurrency(daily: readonly DailyRow[], split: boolean, storeCurrency: string, now: Date) {
    if (daily.every((row) => row.currency === storeCurrency)) return null;
    const rows = await this.convert(daily.map((row) => ({ ...row, currency: row.currency === 'UNKNOWN' ? null : row.currency })), storeCurrency, now);
    return {
      currency: storeCurrency,
      points: pointsOf(rows.flatMap((row) => (row.currency === storeCurrency ? [{ ...row, currency: storeCurrency }] : [])), split),
      leftOut: [...new Set(rows.filter((row) => row.currency !== storeCurrency).map((row) => row.currency ?? 'UNKNOWN'))].sort(),
    };
  }
}

export const advertisingDailyReadService = new AdvertisingDailyReadService();
