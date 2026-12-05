import { createHash } from 'node:crypto';
import type { PixelAttributionRepository} from './pixel-attribution.repository.js';
import { type AttributionDailyInput, type AttributionPathDailyInput, type MetaTargetEvidenceDailyInput } from './pixel-attribution.repository.js';


export const LOOKBACK_DAYS = 30;
export const SESSION_PAGE_SIZE = 1_000;
export const DIRTY_SESSION_BATCH = 1_000;
export const MAX_DIRTY_STORES = 50;
export const MAPPING_SUGGESTION_MIN_SESSIONS = 5;
export const MAPPING_SUGGESTION_MIN_VIEW_RATE = 0.6;
export const MAX_PIXEL_ONLY_MAPPING_CONFIDENCE = 0.69;

export type AttributionSession = Awaited<
  ReturnType<PixelAttributionRepository['findSessionsForWindow']>
>[number];
export type AttributionTouch = AttributionSession['touches'][number];
export type ValidOrder = Awaited<ReturnType<PixelAttributionRepository['findValidOrders']>>[number];
export type JourneySession = Awaited<
  ReturnType<PixelAttributionRepository['findVisitorJourneySessions']>
>[number];
export type JourneyTouch = JourneySession['touches'][number];
export type TargetType = 'PRODUCT' | 'COLLECTION';

export type AttributionAccumulator = AttributionDailyInput & {
  touchedSessionCount: number;
  linkedPurchaseSessionCount: number;
  firstTouchPurchaseSessionCount: number;
  lastTouchPurchaseSessionCount: number;
  assistedPurchaseSessionCount: number;
  singleTouchPurchaseSessionCount: number;
  crossSessionPurchaseCount: number;
  conversionDelayMsTotal: bigint;
  conversionDelayCount: number;
  exactMetaResolutionSessionCount: number;
};

export type PathAccumulator = AttributionPathDailyInput & {
  sessionCount: number;
  linkedPurchaseSessionCount: number;
  crossSessionPurchaseCount: number;
  conversionDelayMsTotal: bigint;
  conversionDelayCount: number;
};

export type TargetAccumulator = MetaTargetEvidenceDailyInput & {
  interactedSessionCount: number;
  viewedSessionCount: number;
  addToCartSessionCount: number;
  linkedPurchaseSessionCount: number;
  firstTouchPurchaseSessionCount: number;
  lastTouchPurchaseSessionCount: number;
  assistedPurchaseSessionCount: number;
};

export interface FlattenedTouch extends JourneyTouch {
  journeySessionId: string;
  journeySessionStartedAt: Date;
}

export interface TouchIdentity {
  key: string;
  source: AttributionTouch['source'];
  metaCampaignId: string | null;
  metaAdSetId: string | null;
  metaAdId: string | null;
  metaCampaignExternalId: string | null;
  metaAdSetExternalId: string | null;
  metaAdExternalId: string | null;
  exactMeta: boolean;
}

export function bucketDate(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

export function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function safeRate(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

export function numberValue(value: number | bigint | null | undefined): number {
  if (typeof value === 'bigint') return Number(value);
  return value ?? 0;
}

export function sourceKey(source: AttributionTouch['source']): string {
  return `source:${source}`;
}

export function exactMetaIdentity(touch: AttributionTouch | JourneyTouch): TouchIdentity | null {
  if (touch.source !== 'META' || !touch.metaAdId || touch.metaResolutionStatus !== 'EXACT') return null;
  return {
    key: `meta-ad:${touch.metaAdId}`,
    source: 'META',
    metaCampaignId: touch.metaCampaignId,
    metaAdSetId: touch.metaAdSetId,
    metaAdId: touch.metaAdId,
    metaCampaignExternalId: touch.metaCampaignExternalId,
    metaAdSetExternalId: touch.metaAdSetExternalId,
    metaAdExternalId: touch.metaAdExternalId,
    exactMeta: true,
  };
}

export function sourceIdentity(touch: AttributionTouch | JourneyTouch): TouchIdentity {
  return {
    key: sourceKey(touch.source),
    source: touch.source,
    metaCampaignId: null,
    metaAdSetId: null,
    metaAdId: null,
    metaCampaignExternalId: null,
    metaAdSetExternalId: null,
    metaAdExternalId: null,
    exactMeta: false,
  };
}

export function newAttributionRow(
  storeId: string,
  day: Date,
  identity: TouchIdentity,
  dimension: 'SOURCE' | 'META_AD',
): AttributionAccumulator {
  return {
    storeId,
    bucketDate: day,
    dimension,
    dimensionKey: identity.key,
    source: identity.source,
    metaCampaignId: identity.metaCampaignId,
    metaAdSetId: identity.metaAdSetId,
    metaAdId: identity.metaAdId,
    metaCampaignExternalId: identity.metaCampaignExternalId,
    metaAdSetExternalId: identity.metaAdSetExternalId,
    metaAdExternalId: identity.metaAdExternalId,
    touchedSessionCount: 0,
    linkedPurchaseSessionCount: 0,
    firstTouchPurchaseSessionCount: 0,
    lastTouchPurchaseSessionCount: 0,
    assistedPurchaseSessionCount: 0,
    singleTouchPurchaseSessionCount: 0,
    crossSessionPurchaseCount: 0,
    conversionDelayMsTotal: 0n,
    conversionDelayCount: 0,
    exactMetaResolutionSessionCount: 0,
  };
}

export function newPathRow(storeId: string, day: Date, path: string): PathAccumulator {
  return {
    storeId,
    bucketDate: day,
    pathHash: hash(path),
    path,
    sessionCount: 0,
    linkedPurchaseSessionCount: 0,
    crossSessionPurchaseCount: 0,
    conversionDelayMsTotal: 0n,
    conversionDelayCount: 0,
  };
}

export function newTargetRow(input: {
  storeId: string;
  day: Date;
  ad: TouchIdentity;
  targetType: TargetType;
  targetKey: string;
  productId?: string | null;
  collectionId?: string | null;
  productExternalId?: string | null;
  variantExternalId?: string | null;
  collectionExternalId?: string | null;
}): TargetAccumulator {
  return {
    storeId: input.storeId,
    bucketDate: input.day,
    metaAdId: input.ad.metaAdId!,
    metaAdExternalId: input.ad.metaAdExternalId!,
    targetType: input.targetType,
    targetKey: input.targetKey,
    productId: input.productId ?? null,
    collectionId: input.collectionId ?? null,
    productExternalId: input.productExternalId ?? null,
    variantExternalId: input.variantExternalId ?? null,
    collectionExternalId: input.collectionExternalId ?? null,
    interactedSessionCount: 0,
    viewedSessionCount: 0,
    addToCartSessionCount: 0,
    linkedPurchaseSessionCount: 0,
    firstTouchPurchaseSessionCount: 0,
    lastTouchPurchaseSessionCount: 0,
    assistedPurchaseSessionCount: 0,
  };
}

export function sourcePath(touches: Array<AttributionTouch | JourneyTouch>): string {
  const sources: string[] = [];
  for (const touch of touches) {
    if (sources.at(-1) !== touch.source) sources.push(touch.source);
  }
  return sources.length > 0 ? sources.join('>') : 'UNKNOWN';
}

export function uniqueIdentities(touches: Array<AttributionTouch | JourneyTouch>): TouchIdentity[] {
  const identities = new Map<string, TouchIdentity>();
  for (const touch of touches) {
    const source = sourceIdentity(touch);
    identities.set(source.key, source);
    const meta = exactMetaIdentity(touch);
    if (meta) identities.set(meta.key, meta);
  }
  return [...identities.values()];
}

export function flattenJourney(sessions: JourneySession[]): FlattenedTouch[] {
  return sessions
    .flatMap((session) =>
      session.touches.map((touch) => ({
        ...touch,
        journeySessionId: session.id,
        journeySessionStartedAt: session.startedAt,
      })),
    )
    .sort((left, right) => {
      const time = left.eventAt.getTime() - right.eventAt.getTime();
      if (time !== 0) return time;
      return left.ordinal - right.ordinal;
    });
}

export function validPurchaseDelay(current: AttributionSession, journeySessions: JourneySession[]): number | null {
  if (!current.checkoutCompletedAt) return null;
  const firstStart = journeySessions.reduce(
    (earliest, session) => (session.startedAt < earliest ? session.startedAt : earliest),
    current.startedAt,
  );
  const delay = current.checkoutCompletedAt.getTime() - firstStart.getTime();
  return delay >= 0 ? delay : null;
}

export function productTargetKey(product: AttributionSession['products'][number]): string {
  if (product.productId) return `product:${product.productId}`;
  if (product.shopifyProductExternalId) return `product-external:${product.shopifyProductExternalId}`;
  if (product.variantId) return `variant:${product.variantId}`;
  return `variant-external:${product.shopifyVariantExternalId ?? product.identityKey}`;
}

export function collectionTargetKey(collection: AttributionSession['collections'][number]): string {
  return collection.collectionId
    ? `collection:${collection.collectionId}`
    : `collection-external:${collection.shopifyCollectionExternalId}`;
}

export function productPurchased(product: AttributionSession['products'][number], order: ValidOrder | null): boolean {
  if (!order) return false;
  return order.lineItems.some((line) => {
    if (product.productId && line.productId === product.productId) return true;
    if (product.shopifyProductExternalId && line.shopifyProductId === product.shopifyProductExternalId) return true;
    if (product.variantId && line.variantId === product.variantId) return true;
    return Boolean(
      product.shopifyVariantExternalId && line.shopifyVariantId === product.shopifyVariantExternalId,
    );
  });
}

export function attributionSnapshot(sum: Record<string, number | bigint | null> | undefined) {
  const touchedSessions = numberValue(sum?.touchedSessionCount);
  const purchases = numberValue(sum?.linkedPurchaseSessionCount);
  const delayCount = numberValue(sum?.conversionDelayCount);
  return {
    touchedSessions,
    linkedPurchaseSessions: purchases,
    firstTouchPurchaseSessions: numberValue(sum?.firstTouchPurchaseSessionCount),
    lastTouchPurchaseSessions: numberValue(sum?.lastTouchPurchaseSessionCount),
    assistedPurchaseSessions: numberValue(sum?.assistedPurchaseSessionCount),
    singleTouchPurchaseSessions: numberValue(sum?.singleTouchPurchaseSessionCount),
    crossSessionPurchaseSessions: numberValue(sum?.crossSessionPurchaseCount),
    touchToPurchaseRate: safeRate(purchases, touchedSessions),
    averageJourneyToPurchaseMs:
      delayCount > 0 ? numberValue(sum?.conversionDelayMsTotal) / delayCount : null,
    exactMetaResolutionSessions: numberValue(sum?.exactMetaResolutionSessionCount),
  };
}

export function pathSnapshot(path: string, sum: Record<string, number | bigint | null> | undefined) {
  const sessions = numberValue(sum?.sessionCount);
  const purchases = numberValue(sum?.linkedPurchaseSessionCount);
  const delayCount = numberValue(sum?.conversionDelayCount);
  const kind = path.startsWith('JOURNEY:') ? 'PURCHASE_JOURNEY' : 'SESSION';
  return {
    kind,
    sessions,
    linkedPurchaseSessions: purchases,
    crossSessionPurchaseSessions: numberValue(sum?.crossSessionPurchaseCount),
    purchaseRate: kind === 'SESSION' ? safeRate(purchases, sessions) : null,
    averageJourneyToPurchaseMs:
      delayCount > 0 ? numberValue(sum?.conversionDelayMsTotal) / delayCount : null,
  };
}

export function pathMetricValues(snapshot: ReturnType<typeof pathSnapshot>) {
  return {
    sessions: snapshot.sessions,
    linkedPurchaseSessions: snapshot.linkedPurchaseSessions,
    crossSessionPurchaseSessions: snapshot.crossSessionPurchaseSessions,
    purchaseRate: snapshot.purchaseRate,
    averageJourneyToPurchaseMs: snapshot.averageJourneyToPurchaseMs,
  };
}

export function quality(context: Awaited<ReturnType<PixelAttributionRepository['getStoreContext']>>) {
  if (!context) return { state: 'NOT_READY' as const, limitations: ['PIXEL_STORE_NOT_FOUND'] };
  const rollup = context.storefrontAttributionRollup;
  if (!rollup?.lastRolledUpAt) {
    return {
      state: 'NOT_READY' as const,
      limitations: ['PIXEL_ATTRIBUTION_NOT_ROLLED_UP'],
      latestPixelEventAt: context.pixelInstallation?.lastEventAt ?? null,
      lastRolledUpAt: null,
    };
  }
  return {
    state: rollup.lastError ? ('DEGRADED' as const) : ('READY' as const),
    limitations: rollup.lastError ? ['PIXEL_ATTRIBUTION_ROLLUP_ERROR'] : [],
    latestPixelEventAt: context.pixelInstallation?.lastEventAt ?? null,
    rolledThroughSessionUpdatedAt: rollup.rolledThroughSessionUpdatedAt,
    lastRolledUpAt: rollup.lastRolledUpAt,
  };
}
