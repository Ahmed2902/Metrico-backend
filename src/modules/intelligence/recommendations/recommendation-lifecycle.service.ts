import { AppError } from '../../../errors/app-error.js';
import { recommendationDecision } from './recommendation-decision.js';
import {
  recommendationLifecycleRepository,
  type RecommendationLifecycleRepository,
} from './recommendation-lifecycle.repository.js';
import {
  publicRecommendation,
  recommendationHasRequiredEvidence,
} from './recommendation-public-contract.js';
import type {
  RecommendationDraft,
  RecommendationLifecycleState,
} from '../intelligence.types.js';

type RankedRecommendation = RecommendationDraft & { priority: number };
type RecommendationQualityItem = {
  code: string;
  status: 'HEALTHY' | 'WARNING' | 'BLOCKED';
  surface: string;
  provider?: string;
  accountId?: string;
};

export type RecommendationOccurrenceInput = Pick<
  RecommendationDraft,
  | 'ruleId'
  | 'ruleVersion'
  | 'entityType'
  | 'entityId'
  | 'externalEntityId'
  | 'title'
> & {
  observationStart: Date | string;
  observationEnd: Date | string;
};

function occurrenceTimestamp(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function recommendationOccurrenceKey(
  recommendation: RecommendationOccurrenceInput,
): string {
  const entity =
    recommendation.entityId ?? recommendation.externalEntityId ?? recommendation.title;
  return [
    recommendation.ruleId,
    recommendation.ruleVersion,
    recommendation.entityType,
    entity,
    occurrenceTimestamp(recommendation.observationStart),
    occurrenceTimestamp(recommendation.observationEnd),
  ].join(':');
}

function transitionTimestamps(state: RecommendationLifecycleState, now: Date) {
  switch (state) {
    case 'REVIEWED':
      return { reviewedAt: now };
    case 'DISMISSED':
      return { dismissedAt: now };
    case 'RESOLVED':
      return { resolvedAt: now };
    case 'OPEN':
      return { reopenedAt: now };
  }
}

function lifecycleStorageUnavailable(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? String(error.code) : '';
  return code === 'P2021' || code === 'P2022';
}

function entityKey(type: RecommendationDraft['entityType'], id: string) {
  return `${type}:${id}`;
}

export async function loadEntityNames(
  repository: RecommendationLifecycleRepository,
  storeId: string,
  recommendations: RankedRecommendation[],
) {
  const ids = {
    accounts: new Set<string>(),
    campaigns: new Set<string>(),
    groups: new Set<string>(),
    adSets: new Set<string>(),
    ads: new Set<string>(),
    creatives: new Set<string>(),
    products: new Set<string>(),
    collections: new Set<string>(),
  };

  for (const recommendation of recommendations) {
    if (!recommendation.entityId || recommendation.entityName) continue;
    if (recommendation.entityType === 'AD_ACCOUNT') ids.accounts.add(recommendation.entityId);
    else if (recommendation.entityType === 'CAMPAIGN') ids.campaigns.add(recommendation.entityId);
    else if (recommendation.entityType === 'GROUP') ids.groups.add(recommendation.entityId);
    else if (recommendation.entityType === 'AD_SET') ids.adSets.add(recommendation.entityId);
    else if (recommendation.entityType === 'AD') ids.ads.add(recommendation.entityId);
    else if (recommendation.entityType === 'CREATIVE') ids.creatives.add(recommendation.entityId);
    else if (recommendation.entityType === 'PRODUCT') ids.products.add(recommendation.entityId);
    else if (recommendation.entityType === 'COLLECTION') ids.collections.add(recommendation.entityId);
  }

  const [accounts, campaigns, groups, adSets, ads, creatives, products, collections] =
    await repository.findEntityNames(storeId, ids);

  const names = new Map<string, string>();
  for (const item of accounts) names.set(entityKey('AD_ACCOUNT', item.id), item.name);
  for (const item of campaigns) names.set(entityKey('CAMPAIGN', item.id), item.name);
  for (const item of groups) names.set(entityKey('GROUP', item.id), item.name);
  for (const item of adSets) names.set(entityKey('AD_SET', item.id), item.name);
  for (const item of ads) names.set(entityKey('AD', item.id), item.name);
  for (const item of creatives) {
    names.set(entityKey('CREATIVE', item.id), item.title ?? item.name ?? `Creative ${item.id}`);
  }
  for (const item of products) names.set(entityKey('PRODUCT', item.id), item.title);
  for (const item of collections) names.set(entityKey('COLLECTION', item.id), item.title);
  return names;
}

function decorateRecommendation(
  recommendation: RankedRecommendation,
  lifecycle: { state: RecommendationLifecycleState; updatedAt: Date } | null | undefined,
  entityName: string | null,
) {
  const occurrenceKey = recommendationOccurrenceKey(recommendation);
  const decision = recommendationDecision(recommendation);
  return publicRecommendation({
    ...recommendation,
    entityName: recommendation.entityName ?? entityName,
    ...decision,
    occurrenceKey,
    lifecycleState: lifecycle?.state ?? ('OPEN' as const),
    lifecycleUpdatedAt: lifecycle?.updatedAt ?? null,
  });
}

export class RecommendationLifecycleService {
  constructor(
    private readonly repository: RecommendationLifecycleRepository = recommendationLifecycleRepository,
  ) {}

  async attach(
    storeId: string,
    recommendations: RankedRecommendation[],
    dataQuality: readonly RecommendationQualityItem[] = [],
  ) {
    const supported = recommendations.filter((recommendation) =>
      recommendationHasRequiredEvidence(recommendation, dataQuality),
    );
    const occurrenceKeys = supported.map(recommendationOccurrenceKey);
    const entityNamesPromise = loadEntityNames(this.repository, storeId, supported);
    let stored: Array<{
      occurrenceKey: string;
      state: RecommendationLifecycleState;
      updatedAt: Date;
    }> = [];

    if (occurrenceKeys.length > 0) {
      try {
        stored = await this.repository.findStored(storeId, occurrenceKeys);
      } catch (error) {
        if (!lifecycleStorageUnavailable(error)) throw error;
      }
    }

    const entityNames = await entityNamesPromise;
    const storedByKey = new Map(stored.map((item) => [item.occurrenceKey, item]));
    return supported.map((recommendation) =>
      decorateRecommendation(
        recommendation,
        storedByKey.get(recommendationOccurrenceKey(recommendation)) ?? null,
        recommendation.entityId
          ? entityNames.get(entityKey(recommendation.entityType, recommendation.entityId)) ?? null
          : null,
      ),
    );
  }

  async setState(
    storeId: string,
    occurrenceKey: string,
    state: RecommendationLifecycleState,
    currentRecommendations: RecommendationOccurrenceInput[],
  ) {
    const issuedForCurrentRecommendation = currentRecommendations.some(
      (recommendation) => recommendationOccurrenceKey(recommendation) === occurrenceKey,
    );
    if (!issuedForCurrentRecommendation) {
      throw new AppError(
        'Recommendation occurrence is not available in the current evidence window.',
        404,
        'RECOMMENDATION_OCCURRENCE_NOT_FOUND',
      );
    }

    const now = new Date();
    const timestamps = transitionTimestamps(state, now);

    try {
      return await this.repository.upsertState(storeId, occurrenceKey, state, timestamps);
    } catch (error) {
      if (lifecycleStorageUnavailable(error)) {
        throw new AppError(
          'Recommendation lifecycle storage is not available. Apply the latest database migrations and retry.',
          503,
          'RECOMMENDATION_LIFECYCLE_UNAVAILABLE',
        );
      }
      throw error;
    }
  }
}

export const recommendationLifecycleService = new RecommendationLifecycleService();
