import { createHash } from 'node:crypto';
import type { PixelBehaviorRepository} from './pixel-behavior.repository.js';
import { type BehaviorDailyInput } from './pixel-behavior.repository.js';


export const SESSION_PAGE_SIZE = 1_000;
export const DIRTY_SESSION_BATCH = 1_000;
export const MAX_DIRTY_STORES = 50;
export const SAFE_HANDLE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

export type BehaviorSession = Awaited<
  ReturnType<PixelBehaviorRepository['findSessionsForWindow']>
>[number];
export type ValidOrder = Awaited<ReturnType<PixelBehaviorRepository['findValidOrders']>>[number];
export type SessionProduct = BehaviorSession['products'][number];
export type BehaviorDimension = 'PRODUCT' | 'COLLECTION' | 'LANDING_PAGE';
export type Resolution = 'NONE' | 'EXACT' | 'PARTIAL' | 'UNRESOLVED' | 'CONFLICT';

export type DailyAccumulator = BehaviorDailyInput & {
  sessionCount: number;
  pageViewCount: number;
  productViewCount: number;
  collectionViewCount: number;
  searchCount: number;
  addToCartCount: number;
  removeFromCartCount: number;
  cartViewCount: number;
  productViewSessionCount: number;
  collectionViewSessionCount: number;
  searchSessionCount: number;
  addToCartSessionCount: number;
  cartViewSessionCount: number;
  cartViewCheckoutSessionCount: number;
  cartViewPurchaseSessionCount: number;
  checkoutStartSessionCount: number;
  checkoutCompletedSessionCount: number;
  linkedPurchaseSessionCount: number;
  conversionDelayMsTotal: bigint;
  conversionDelayCount: number;
  exactResolutionSessionCount: number;
  partialResolutionSessionCount: number;
  unresolvedResolutionSessionCount: number;
  conflictResolutionSessionCount: number;
};

export interface ProductInteraction {
  dimensionKey: string;
  productId: string | null;
  variantId: string | null;
  productExternalId: string | null;
  variantExternalId: string | null;
  viewCount: number;
  addToCartCount: number;
  removeFromCartCount: number;
  resolutionStatus: Resolution;
}

export const RESOLUTION_RANK: Record<Resolution, number> = {
  NONE: 0,
  EXACT: 1,
  PARTIAL: 2,
  UNRESOLVED: 3,
  CONFLICT: 4,
};

export function maxResolution(left: Resolution, right: Resolution): Resolution {
  return RESOLUTION_RANK[right] > RESOLUTION_RANK[left] ? right : left;
}

export function bucketDate(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

export function safeRate(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

export function numberValue(value: number | bigint | null | undefined): number {
  if (typeof value === 'bigint') return Number(value);
  return value ?? 0;
}

export function landingHash(url: string): string {
  return createHash('sha256').update(url).digest('hex');
}

export function durableLandingPage(url: string): string | null {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) return `${parsed.origin}/`;

    const [root, first, second] = segments;
    if ((root === 'products' || root === 'collections' || root === 'pages') && first && SAFE_HANDLE.test(first)) {
      return `${parsed.origin}/${root}/${first}`;
    }
    if (root === 'blogs' && first && SAFE_HANDLE.test(first)) {
      if (second && SAFE_HANDLE.test(second)) return `${parsed.origin}/blogs/${first}/${second}`;
      return `${parsed.origin}/blogs/${first}`;
    }
    if (root === 'search' || root === 'cart') return `${parsed.origin}/${root}`;

    return `${parsed.origin}/:other`;
  } catch {
    return null;
  }
}

export function productKey(row: SessionProduct): string {
  if (row.productId) return `product:${row.productId}`;
  if (row.shopifyProductExternalId) return `product-external:${row.shopifyProductExternalId}`;
  if (row.variantId) return `variant:${row.variantId}`;
  if (row.shopifyVariantExternalId) return `variant-external:${row.shopifyVariantExternalId}`;
  return `unresolved:${row.identityKey}`;
}

export function newAccumulator(input: {
  storeId: string;
  bucketDate: Date;
  dimension: DailyAccumulator['dimension'];
  dimensionKey: string;
  productId?: string | null;
  variantId?: string | null;
  collectionId?: string | null;
  productExternalId?: string | null;
  variantExternalId?: string | null;
  collectionExternalId?: string | null;
  landingPageHash?: string | null;
  landingPageUrl?: string | null;
}): DailyAccumulator {
  return {
    storeId: input.storeId,
    bucketDate: input.bucketDate,
    dimension: input.dimension,
    dimensionKey: input.dimensionKey,
    productId: input.productId ?? null,
    variantId: input.variantId ?? null,
    collectionId: input.collectionId ?? null,
    productExternalId: input.productExternalId ?? null,
    variantExternalId: input.variantExternalId ?? null,
    collectionExternalId: input.collectionExternalId ?? null,
    landingPageHash: input.landingPageHash ?? null,
    landingPageUrl: input.landingPageUrl ?? null,
    sessionCount: 0,
    pageViewCount: 0,
    productViewCount: 0,
    collectionViewCount: 0,
    searchCount: 0,
    addToCartCount: 0,
    removeFromCartCount: 0,
    cartViewCount: 0,
    productViewSessionCount: 0,
    collectionViewSessionCount: 0,
    searchSessionCount: 0,
    addToCartSessionCount: 0,
    cartViewSessionCount: 0,
    cartViewCheckoutSessionCount: 0,
    cartViewPurchaseSessionCount: 0,
    checkoutStartSessionCount: 0,
    checkoutCompletedSessionCount: 0,
    linkedPurchaseSessionCount: 0,
    conversionDelayMsTotal: 0n,
    conversionDelayCount: 0,
    exactResolutionSessionCount: 0,
    partialResolutionSessionCount: 0,
    unresolvedResolutionSessionCount: 0,
    conflictResolutionSessionCount: 0,
  };
}

export function conversionDelay(session: BehaviorSession, validPurchase: boolean): number | null {
  if (!validPurchase || !session.checkoutCompletedAt) return null;
  const delay = session.checkoutCompletedAt.getTime() - session.startedAt.getTime();
  return delay >= 0 ? delay : null;
}

export function addCommonSession(
  row: DailyAccumulator,
  session: BehaviorSession,
  validPurchase: boolean,
  delay: number | null,
) {
  row.sessionCount += 1;
  row.pageViewCount += session.pageViewCount;
  row.productViewCount += session.productViewCount;
  row.collectionViewCount += session.collectionViewCount;
  row.searchCount += session.searchCount;
  row.addToCartCount += session.addToCartCount;
  row.removeFromCartCount += session.removeFromCartCount;
  row.cartViewCount += session.cartViewCount;
  if (session.productViewCount > 0) row.productViewSessionCount += 1;
  if (session.collectionViewCount > 0) row.collectionViewSessionCount += 1;
  if (session.searchCount > 0) row.searchSessionCount += 1;
  if (session.addToCartCount > 0) row.addToCartSessionCount += 1;
  if (session.cartViewCount > 0) {
    row.cartViewSessionCount += 1;
    if (session.checkoutStartedAt) row.cartViewCheckoutSessionCount += 1;
    if (validPurchase) row.cartViewPurchaseSessionCount += 1;
  }
  if (session.checkoutStartedAt) row.checkoutStartSessionCount += 1;
  if (session.checkoutCompletedAt) row.checkoutCompletedSessionCount += 1;
  if (validPurchase) row.linkedPurchaseSessionCount += 1;
  if (delay !== null) {
    row.conversionDelayMsTotal += BigInt(delay);
    row.conversionDelayCount += 1;
  }
}

export function addResolution(row: DailyAccumulator, resolution: Resolution) {
  if (resolution === 'EXACT') row.exactResolutionSessionCount += 1;
  if (resolution === 'PARTIAL') row.partialResolutionSessionCount += 1;
  if (resolution === 'UNRESOLVED') row.unresolvedResolutionSessionCount += 1;
  if (resolution === 'CONFLICT') row.conflictResolutionSessionCount += 1;
}

export function mergeSessionProducts(products: SessionProduct[]): ProductInteraction[] {
  const merged = new Map<string, ProductInteraction>();
  for (const product of products) {
    const dimensionKey = productKey(product);
    const current = merged.get(dimensionKey) ?? {
      dimensionKey,
      productId: product.productId,
      variantId: product.variantId,
      productExternalId: product.shopifyProductExternalId,
      variantExternalId: product.shopifyVariantExternalId,
      viewCount: 0,
      addToCartCount: 0,
      removeFromCartCount: 0,
      resolutionStatus: 'NONE' as Resolution,
    };
    current.viewCount += product.viewCount;
    current.addToCartCount += product.addToCartCount;
    current.removeFromCartCount += product.removeFromCartCount;
    current.resolutionStatus = maxResolution(current.resolutionStatus, product.resolutionStatus);
    current.productId ??= product.productId;
    current.variantId ??= product.variantId;
    current.productExternalId ??= product.shopifyProductExternalId;
    current.variantExternalId ??= product.shopifyVariantExternalId;
    merged.set(dimensionKey, current);
  }
  return [...merged.values()];
}

export function purchasedProduct(interaction: ProductInteraction, order: ValidOrder | null): boolean {
  if (!order) return false;
  return order.lineItems.some((line) => {
    if (interaction.productId && line.productId === interaction.productId) return true;
    if (interaction.productExternalId && line.shopifyProductId === interaction.productExternalId) return true;
    if (interaction.variantId && line.variantId === interaction.variantId) return true;
    return Boolean(
      interaction.variantExternalId && line.shopifyVariantId === interaction.variantExternalId,
    );
  });
}

export function snapshot(sum: Record<string, number | bigint | null> | null | undefined) {
  const sessions = numberValue(sum?.sessionCount);
  const productViewSessions = numberValue(sum?.productViewSessionCount);
  const addToCartSessions = numberValue(sum?.addToCartSessionCount);
  const cartViewSessions = numberValue(sum?.cartViewSessionCount);
  const cartViewCheckoutSessions = numberValue(sum?.cartViewCheckoutSessionCount);
  const cartViewPurchaseSessions = numberValue(sum?.cartViewPurchaseSessionCount);
  const checkoutStartSessions = numberValue(sum?.checkoutStartSessionCount);
  const linkedPurchaseSessions = numberValue(sum?.linkedPurchaseSessionCount);
  const delayCount = numberValue(sum?.conversionDelayCount);
  const delayTotal = numberValue(sum?.conversionDelayMsTotal);

  return {
    sessions,
    pageViews: numberValue(sum?.pageViewCount),
    productViews: numberValue(sum?.productViewCount),
    collectionViews: numberValue(sum?.collectionViewCount),
    searches: numberValue(sum?.searchCount),
    addToCartEvents: numberValue(sum?.addToCartCount),
    removeFromCartEvents: numberValue(sum?.removeFromCartCount),
    cartViews: numberValue(sum?.cartViewCount),
    productViewSessions,
    collectionViewSessions: numberValue(sum?.collectionViewSessionCount),
    searchSessions: numberValue(sum?.searchSessionCount),
    addToCartSessions,
    cartViewSessions,
    cartViewCheckoutSessions,
    cartViewPurchaseSessions,
    checkoutStartSessions,
    checkoutCompletedSessions: numberValue(sum?.checkoutCompletedSessionCount),
    linkedPurchaseSessions,
    productViewRate: safeRate(productViewSessions, sessions),
    addToCartRate: safeRate(addToCartSessions, sessions),
    cartViewRate: safeRate(cartViewSessions, sessions),
    viewToCartRate: safeRate(addToCartSessions, productViewSessions),
    cartViewToCheckoutRate: safeRate(cartViewCheckoutSessions, cartViewSessions),
    checkoutStartRate: safeRate(checkoutStartSessions, sessions),
    linkedPurchaseRate: safeRate(linkedPurchaseSessions, sessions),
    cartToPurchaseRate: safeRate(linkedPurchaseSessions, addToCartSessions),
    cartViewToPurchaseRate: safeRate(cartViewPurchaseSessions, cartViewSessions),
    checkoutToPurchaseRate: safeRate(linkedPurchaseSessions, checkoutStartSessions),
    averageSessionToPurchaseMs: delayCount > 0 ? delayTotal / delayCount : null,
    exactResolutionSessions: numberValue(sum?.exactResolutionSessionCount),
    partialResolutionSessions: numberValue(sum?.partialResolutionSessionCount),
    unresolvedResolutionSessions: numberValue(sum?.unresolvedResolutionSessionCount),
    conflictResolutionSessions: numberValue(sum?.conflictResolutionSessionCount),
  };
}

export function quality(context: Awaited<ReturnType<PixelBehaviorRepository['getStoreContext']>>) {
  if (!context) return { state: 'NOT_READY' as const, limitations: ['PIXEL_STORE_NOT_FOUND'] };
  const rollup = context.storefrontBehaviorRollup;
  if (!rollup?.lastRolledUpAt) {
    return {
      state: 'NOT_READY' as const,
      limitations: ['PIXEL_ANALYTICS_NOT_ROLLED_UP'],
      latestPixelEventAt: context.pixelInstallation?.lastEventAt ?? null,
      lastRolledUpAt: null,
    };
  }
  return {
    state: rollup.lastError ? ('DEGRADED' as const) : ('READY' as const),
    limitations: rollup.lastError ? ['PIXEL_ANALYTICS_ROLLUP_ERROR'] : [],
    latestPixelEventAt: context.pixelInstallation?.lastEventAt ?? null,
    rolledThroughMaterializedAt: rollup.rolledThroughMaterializedAt,
    lastRolledUpAt: rollup.lastRolledUpAt,
  };
}
