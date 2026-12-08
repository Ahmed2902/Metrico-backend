import { AppError } from '../../../errors/app-error.js';
import {
  advertisingDailyReadRepository,
  type AdvertisingDailyReadRepository,
} from './advertising-daily.read.repository.js';
import { unifiedAdvertisingScopeService } from '../../advertising/index.js';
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

export class AdvertisingDailyReadService {
  constructor(
    private readonly repository: AdvertisingDailyReadRepository = advertisingDailyReadRepository,
  ) {}

  async read(storeId: string, query: UnifiedAdvertisingDailyQuery, now = new Date()) {
    const store = await this.repository.findStoreTimezone(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');

    const windows = resolveAnalyticsWindows(query, store.ianaTimezone, now);
    const scope = await unifiedAdvertisingScopeService.resolve({
      storeId,
      provider: query.provider,
      accountId: query.accountId,
      currency: query.currency,
    });
    const grouped = new Map<string, DailyPoint>();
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
        const date = row.date.toISOString().slice(0, 10);
        const key = split ? `${provider}:${date}:${currency}` : `${date}:${currency}`;
        const point = grouped.get(key) ?? {
          ...(split ? { provider } : {}),
          date,
          currency,
          spend: 0,
          purchaseValue: 0,
          purchases: 0,
          impressions: 0,
          clicks: 0,
        };

        point.spend += numeric(row._sum.spend);
        point.impressions += numeric(row._sum.impressions);
        point.clicks += numeric(row._sum.clicks);

        if (point.purchaseValue !== null) {
          point.purchaseValue =
            row._count.conversionValue === row._count._all
              ? point.purchaseValue + numeric(row._sum.conversionValue)
              : null;
        }
        if (point.purchases !== null) {
          point.purchases =
            row._count.conversions === row._count._all
              ? point.purchases + numeric(row._sum.conversions)
              : null;
        }

        grouped.set(key, point);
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
      points: [...grouped.values()].sort(
        (left, right) =>
          left.date.localeCompare(right.date) ||
          (left.provider ?? '').localeCompare(right.provider ?? '') ||
          left.currency.localeCompare(right.currency),
      ),
      methodology: 'CANONICAL_PROVIDER_DAILY_FACTS_NO_CURRENCY_CONVERSION',
    };
  }
}

export const advertisingDailyReadService = new AdvertisingDailyReadService();
