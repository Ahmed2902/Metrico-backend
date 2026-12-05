import { prisma } from '../../../lib/prisma.js';
import type { RecommendationLifecycleState } from '../intelligence.types.js';

export type RecommendationEntityIds = {
  accounts: Set<string>;
  campaigns: Set<string>;
  groups: Set<string>;
  adSets: Set<string>;
  ads: Set<string>;
  creatives: Set<string>;
  products: Set<string>;
  collections: Set<string>;
};

export class RecommendationLifecycleRepository {
  /** Names for the entities recommendations point at, scoped to the store. */
  findEntityNames(storeId: string, ids: RecommendationEntityIds) {
    return Promise.all([
      ids.accounts.size
      ? prisma.advertisingAccount.findMany({
          where: { id: { in: [...ids.accounts] }, storeId },
          select: { id: true, name: true },
        })
      : Promise.resolve([]),
    ids.campaigns.size
      ? prisma.advertisingCampaign.findMany({
          where: { id: { in: [...ids.campaigns] }, account: { storeId } },
          select: { id: true, name: true },
        })
      : Promise.resolve([]),
    ids.groups.size
      ? prisma.advertisingGroup.findMany({
          where: { id: { in: [...ids.groups] }, account: { storeId } },
          select: { id: true, name: true },
        })
      : Promise.resolve([]),
    ids.adSets.size
      ? prisma.advertisingGroup.findMany({
          where: {
            id: { in: [...ids.adSets] },
            kind: 'AD_SET',
            account: { storeId },
          },
          select: { id: true, name: true },
        })
      : Promise.resolve([]),
    ids.ads.size
      ? prisma.advertisingAd.findMany({
          where: { id: { in: [...ids.ads] }, account: { storeId } },
          select: { id: true, name: true },
        })
      : Promise.resolve([]),
    ids.creatives.size
      ? prisma.advertisingCreative.findMany({
          where: { id: { in: [...ids.creatives] }, account: { storeId } },
          select: { id: true, name: true, title: true },
        })
      : Promise.resolve([]),
    ids.products.size
      ? prisma.product.findMany({
          where: { id: { in: [...ids.products] }, storeId, deletedAt: null },
          select: { id: true, title: true },
        })
      : Promise.resolve([]),
    ids.collections.size
      ? prisma.collection.findMany({
          where: { id: { in: [...ids.collections] }, storeId, deletedAt: null },
          select: { id: true, title: true },
        })
      : Promise.resolve([]),
    ]);
  }

  findStored(storeId: string, occurrenceKeys: string[]) {
    return prisma.recommendationLifecycle.findMany({
      where: { storeId, occurrenceKey: { in: occurrenceKeys } },
      select: { occurrenceKey: true, state: true, updatedAt: true },
    });
  }

  upsertState(
    storeId: string,
    occurrenceKey: string,
    state: RecommendationLifecycleState,
    timestamps: { reviewedAt?: Date; dismissedAt?: Date; resolvedAt?: Date; reopenedAt?: Date },
  ) {
    return prisma.recommendationLifecycle.upsert({
      where: { storeId_occurrenceKey: { storeId, occurrenceKey } },
      create: { storeId, occurrenceKey, state, ...timestamps },
      update: { state, ...timestamps },
      select: {
        occurrenceKey: true,
        state: true,
        reviewedAt: true,
        dismissedAt: true,
        resolvedAt: true,
        reopenedAt: true,
        updatedAt: true,
      },
    });
  }
}

export const recommendationLifecycleRepository = new RecommendationLifecycleRepository();
