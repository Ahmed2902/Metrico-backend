import type { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';

type Window = { from: Date; to: Date };
const inAccounts = (accountIds: string[]) => ({ accountId: { in: accountIds }, deletedAt: null });

const aggregates = {
  _count: { _all: true, conversions: true, conversionValue: true },
  _sum: {
    spend: true,
    impressions: true,
    clicks: true,
    conversions: true,
    conversionValue: true,
  },
} as const;

export class CanonicalPaidMediaReadRepository {
  findStoreTimezone(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { ianaTimezone: true } });
  }

  async countHierarchy(accountIds: string[]) {
    const [campaigns, groups, ads] = await Promise.all([
      prisma.advertisingCampaign.count({ where: inAccounts(accountIds) }),
      prisma.advertisingGroup.count({ where: inAccounts(accountIds) }),
      prisma.advertisingAd.count({ where: inAccounts(accountIds) }),
    ]);
    return { campaigns, groups, ads };
  }

  overviewMetrics(accountIds: string[], level: 'ACCOUNT' | 'AD', window: Window) {
    return prisma.advertisingDailyMetric.groupBy({
      by: ['currency'],
      where: { accountId: { in: accountIds }, level, date: { gte: window.from, lte: window.to } },
      ...aggregates,
      orderBy: { currency: 'asc' },
    });
  }

  listCampaigns(accountIds: string[], skip: number, take: number) {
    return Promise.all([
      prisma.advertisingCampaign.findMany({
        where: inAccounts(accountIds),
        select: {
          id: true,
          accountId: true,
          providerEntityId: true,
          name: true,
          status: true,
          effectiveStatus: true,
          objective: true,
          campaignType: true,
          budgetAmount: true,
          budgetMode: true,
        },
        orderBy: [{ providerUpdatedAt: 'desc' }, { id: 'asc' }],
        skip,
        take,
      }),
      prisma.advertisingCampaign.count({ where: inAccounts(accountIds) }),
    ]);
  }

  listGroups(accountIds: string[], skip: number, take: number) {
    return Promise.all([
      prisma.advertisingGroup.findMany({
        where: inAccounts(accountIds),
        select: {
          id: true,
          accountId: true,
          campaignId: true,
          providerEntityId: true,
          kind: true,
          name: true,
          status: true,
          effectiveStatus: true,
          optimizationGoal: true,
          budgetAmount: true,
          budgetMode: true,
        },
        orderBy: [{ providerUpdatedAt: 'desc' }, { id: 'asc' }],
        skip,
        take,
      }),
      prisma.advertisingGroup.count({ where: inAccounts(accountIds) }),
    ]);
  }

  listAds(accountIds: string[], skip: number, take: number) {
    return Promise.all([
      prisma.advertisingAd.findMany({
        where: inAccounts(accountIds),
        select: {
          id: true,
          accountId: true,
          campaignId: true,
          groupId: true,
          providerEntityId: true,
          name: true,
          status: true,
          effectiveStatus: true,
          format: true,
          landingPageUrl: true,
          targetScope: true,
          targetScopeConfidence: true,
        },
        orderBy: [{ providerUpdatedAt: 'desc' }, { id: 'asc' }],
        skip,
        take,
      }),
      prisma.advertisingAd.count({ where: inAccounts(accountIds) }),
    ]);
  }

  findCampaignById(accountIds: string[], id: string) {
    return prisma.advertisingCampaign.findFirst({ where: { id, ...inAccounts(accountIds) } });
  }

  findCampaignsByExternalId(accountIds: string[], providerEntityId: string) {
    return prisma.advertisingCampaign.findMany({
      where: { providerEntityId, ...inAccounts(accountIds) },
      take: 2,
      orderBy: { id: 'asc' },
    });
  }

  findGroupById(accountIds: string[], id: string) {
    return prisma.advertisingGroup.findFirst({ where: { id, ...inAccounts(accountIds) } });
  }

  findGroupsByExternalId(accountIds: string[], providerEntityId: string) {
    return prisma.advertisingGroup.findMany({
      where: { providerEntityId, ...inAccounts(accountIds) },
      take: 2,
      orderBy: { id: 'asc' },
    });
  }

  findAdById(accountIds: string[], id: string) {
    return prisma.advertisingAd.findFirst({ where: { id, ...inAccounts(accountIds) } });
  }

  findAdsByExternalId(accountIds: string[], providerEntityId: string) {
    return prisma.advertisingAd.findMany({
      where: { providerEntityId, ...inAccounts(accountIds) },
      take: 2,
      orderBy: { id: 'asc' },
    });
  }

  campaignMetricRows(accountIds: string[], level: 'CAMPAIGN' | 'AD', ids: string[], window: Window) {
    return prisma.advertisingDailyMetric.groupBy({
      by: ['campaignId', 'currency'],
      where: {
        accountId: { in: accountIds },
        level,
        campaignId: { in: ids },
        date: { gte: window.from, lte: window.to },
      },
      ...aggregates,
    });
  }

  /** Meta/TikTok: group totals are derived from AD facts. */
  groupMetricRowsFromAds(accountIds: string[], ids: string[], window: Window) {
    return prisma.advertisingDailyMetric.groupBy({
      by: ['groupId', 'currency'],
      where: {
        accountId: { in: accountIds },
        level: 'AD',
        groupId: { in: ids },
        date: { gte: window.from, lte: window.to },
      },
      ...aggregates,
    });
  }

  /** Google: each hierarchy level persists its own facts, so filters pick the level per group. */
  groupMetricRowsByLevel(
    accountIds: string[],
    levelFilters: Prisma.AdvertisingDailyMetricWhereInput[],
    window: Window,
  ) {
    return prisma.advertisingDailyMetric.groupBy({
      by: ['groupId', 'currency'],
      where: {
        accountId: { in: accountIds },
        OR: levelFilters,
        date: { gte: window.from, lte: window.to },
      },
      ...aggregates,
    });
  }

  adMetricRows(accountIds: string[], ids: string[], window: Window) {
    return prisma.advertisingDailyMetric.groupBy({
      by: ['adId', 'currency'],
      where: {
        accountId: { in: accountIds },
        level: 'AD',
        adId: { in: ids },
        date: { gte: window.from, lte: window.to },
      },
      ...aggregates,
    });
  }
}

export const canonicalPaidMediaReadRepository = new CanonicalPaidMediaReadRepository();
