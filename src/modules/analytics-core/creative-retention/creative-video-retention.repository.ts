import { prisma } from '../../../lib/prisma.js';
import type { AnalyticsWindows } from '../metrics/analytics.shared.js';

type RetentionQuery = {
  storeId: string;
  selectedAccountIds: string[];
  windows: AnalyticsWindows;
  creativeIds: string[];
};

export class CreativeVideoRetentionRepository {
  findMetaCreativeMetadata(storeId: string, selectedAccountIds: string[], creativeIds: string[]) {
    return prisma.metaCreative.findMany({
      where: {
        id: { in: creativeIds },
        deletedAt: null,
        adAccount: {
          storeId,
          ...(selectedAccountIds.length > 0 ? { metaAccountId: { in: selectedAccountIds } } : {}),
        },
      },
      select: { id: true, assetFeedSpec: true },
    });
  }

  findMetaInsightRows(input: RetentionQuery) {
    return prisma.metaInsightDaily.findMany({
      where: {
        level: 'AD',
        date: { gte: input.windows.comparison.metaFrom, lte: input.windows.current.metaTo },
        adAccount: {
          storeId: input.storeId,
          metaAccountId: { in: input.selectedAccountIds },
        },
        creativeIdSnapshot: { in: input.creativeIds },
      },
      select: {
        date: true,
        videoMetrics: true,
        creativeIdSnapshot: true,
      },
      orderBy: [{ date: 'asc' }, { creativeIdSnapshot: 'asc' }],
    });
  }

  findCanonicalCreativeMetadata(
    storeId: string,
    selectedAccountIds: string[],
    creativeIds: string[],
  ) {
    return prisma.advertisingCreative.findMany({
      where: {
        id: { in: creativeIds },
        deletedAt: null,
        account: {
          storeId,
          provider: 'META',
          ...(selectedAccountIds.length > 0
            ? { providerEntityId: { in: selectedAccountIds } }
            : {}),
        },
      },
      select: { id: true, videoId: true, providerData: true },
    });
  }

  findCanonicalMetricRows(input: RetentionQuery) {
    return prisma.advertisingDailyMetric.findMany({
      where: {
        level: 'AD',
        date: { gte: input.windows.comparison.metaFrom, lte: input.windows.current.metaTo },
        account: {
          storeId: input.storeId,
          provider: 'META',
          providerEntityId: { in: input.selectedAccountIds },
        },
        creativeIdSnapshot: { in: input.creativeIds },
      },
      select: {
        date: true,
        creativeIdSnapshot: true,
        providerMetrics: true,
      },
      orderBy: [{ date: 'asc' }, { creativeIdSnapshot: 'asc' }],
    });
  }
}

export const creativeVideoRetentionRepository = new CreativeVideoRetentionRepository();
