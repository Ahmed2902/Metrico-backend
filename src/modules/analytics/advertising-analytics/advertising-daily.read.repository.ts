import { prisma } from '../../../lib/prisma.js';
import type { UnifiedAdvertisingDailyQuery, UnifiedAdvertisingProvider } from '../../advertising/index.js';

function bucketDate(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

export class AdvertisingDailyReadRepository {
  findStore(storeId: string) {
    return prisma.store.findUnique({
      where: { id: storeId },
      select: { ianaTimezone: true, currencyCode: true },
    });
  }

  groupDailyMetrics(input: {
    provider: UnifiedAdvertisingProvider;
    accountIds: string[];
    query: UnifiedAdvertisingDailyQuery;
    fromDate: string;
    toDate: string;
  }) {
    const { provider, query } = input;
    return prisma.advertisingDailyMetric.groupBy({
      by: ['date', 'currency'],
      where: {
        accountId: { in: input.accountIds },
        level: query.adId || query.creativeId
          ? 'AD'
          : query.groupId
            ? 'GROUP'
            : query.campaignId
              ? 'CAMPAIGN'
              : provider === 'GOOGLE_ADS'
                ? 'ACCOUNT'
                : 'AD',
        ...(query.adId ? { adId: query.adId } : {}),
        ...(query.creativeId ? { creativeIdSnapshot: query.creativeId } : {}),
        ...(query.groupId ? { groupId: query.groupId } : {}),
        ...(query.campaignId ? { campaignId: query.campaignId } : {}),
        date: {
          gte: bucketDate(input.fromDate),
          lte: bucketDate(input.toDate),
        },
        ...(query.currency ? { currency: query.currency } : {}),
      },
      _sum: {
        spend: true,
        conversionValue: true,
        conversions: true,
        impressions: true,
        clicks: true,
      },
      _count: {
        _all: true,
        conversionValue: true,
        conversions: true,
      },
      orderBy: [{ date: 'asc' }, { currency: 'asc' }],
    });
  }
}

export const advertisingDailyReadRepository = new AdvertisingDailyReadRepository();
