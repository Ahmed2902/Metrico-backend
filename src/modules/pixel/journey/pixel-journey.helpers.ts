import { classifyAcquisition } from '../../tracking-core/attribution/acquisition.js';
import type { StorefrontJourneySource } from '../../tracking-core/privacy/pixel.types.js';
import type { PixelJourneyRepository} from './pixel-journey.repository.js';
import { type SessionCollectionInput, type SessionProductInput, type SessionTouchInput } from './pixel-journey.repository.js';


export const DEFAULT_REPAIR_BATCH = 100;
export const MAX_REPAIR_BATCH = 500;
export const DEFAULT_RETENTION_BATCH = 1_000;
export const MAX_VISITOR_SESSIONS = 100;
export const ORDER_LINK_BASE_RETRY_MS = 5 * 60_000;
export const ORDER_LINK_MAX_RETRY_MS = 6 * 60 * 60_000;

export type JourneyEvent = Awaited<ReturnType<PixelJourneyRepository['findSessionEvents']>>[number];
export type JourneySession = NonNullable<Awaited<ReturnType<PixelJourneyRepository['getSession']>>>;
export type SessionProductAggregate = SessionProductInput & {
  viewCount: number;
  addToCartCount: number;
  removeFromCartCount: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
};
export type SessionCollectionAggregate = SessionCollectionInput & {
  viewCount: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
};

export function nonEmpty(values: Array<string | null>): string[] {
  return values.filter((value): value is string => Boolean(value));
}

export function unique(values: Array<string | null>): string[] {
  return [...new Set(nonEmpty(values))];
}

export function maxDate(values: Date[]): Date {
  return values.reduce((latest, value) => (value > latest ? value : latest));
}

export function minDate(values: Date[]): Date {
  return values.reduce((earliest, value) => (value < earliest ? value : earliest));
}

export function sourceFor(event: JourneyEvent): StorefrontJourneySource {
  if (
    event.metaAdExternalId ||
    event.metaAdSetExternalId ||
    event.metaCampaignExternalId ||
    event.metaClickId
  ) {
    return 'META';
  }
  if (event.googleClickId || event.googleBraidedClickId || event.googleWebBraidedClickId)
    return 'GOOGLE';
  if (event.tiktokClickId || event.tiktokCampaignExternalId || event.tiktokAdGroupExternalId || event.tiktokAdExternalId || event.tiktokCreativeExternalId) return 'TIKTOK';
  if (
    event.utmSource ||
    event.utmMedium ||
    event.utmCampaign ||
    event.utmContent ||
    event.utmTerm
  ) {
    return 'UTM';
  }
  if (event.referrerUrl) return 'REFERRER';
  if (event.landingPageUrl || event.pageUrl) return 'DIRECT';
  return 'UNKNOWN';
}

export function touchSignature(event: JourneyEvent): string {
  return JSON.stringify([
    event.pageUrl,
    event.referrerUrl,
    event.landingPageUrl,
    event.utmSource,
    event.utmMedium,
    event.utmCampaign,
    event.utmContent,
    event.utmTerm,
    event.metaClickId,
    event.googleClickId,
    event.googleBraidedClickId,
    event.googleWebBraidedClickId,
    event.tiktokClickId,
    event.metaCampaignExternalId,
    event.metaAdSetExternalId,
    event.metaAdExternalId,
    event.tiktokCampaignExternalId,
    event.tiktokAdGroupExternalId,
    event.tiktokAdExternalId,
    event.tiktokCreativeExternalId,

  ]);
}

export function buildRawTouches(events: JourneyEvent[]): SessionTouchInput[] {
  const touches: SessionTouchInput[] = [];
  let previousSignature: string | null = null;

  for (const event of events) {
    const signature = touchSignature(event);
    if (touches.length > 0 && signature === previousSignature) continue;
    previousSignature = signature;

    const acquisition = classifyAcquisition(event);
    touches.push({
      ordinal: touches.length + 1,
      eventAt: event.eventAt,
      source: sourceFor(event),
      acquisitionChannel: acquisition.channel,
      acquisitionProvider: acquisition.provider,
      acquisitionBasis: acquisition.basis,
      acquisitionPaid: acquisition.paid,
      acquisitionVersion: acquisition.version,
      landingPageUrl: event.landingPageUrl,
      referrerUrl: event.referrerUrl,
      utmSource: event.utmSource,
      utmMedium: event.utmMedium,
      utmCampaign: event.utmCampaign,
      utmContent: event.utmContent,
      utmTerm: event.utmTerm,
      metaClickId: event.metaClickId,
      googleClickId: event.googleClickId,
      googleBraidedClickId: event.googleBraidedClickId,
      googleWebBraidedClickId: event.googleWebBraidedClickId,
      tiktokClickId: event.tiktokClickId,
      metaCampaignExternalId: event.metaCampaignExternalId,
      metaAdSetExternalId: event.metaAdSetExternalId,
      metaAdExternalId: event.metaAdExternalId,
      tiktokCampaignExternalId: event.tiktokCampaignExternalId,
      tiktokAdGroupExternalId: event.tiktokAdGroupExternalId,
      tiktokAdExternalId: event.tiktokAdExternalId,
      tiktokCreativeExternalId: event.tiktokCreativeExternalId,

      metaCampaignId: null,
      metaAdSetId: null,
      metaAdId: null,
      metaResolutionStatus: 'NONE',
    });
  }

  return touches;
}

export function productIdentity(event: JourneyEvent): string | null {
  if (event.variantExternalId) return `variant:${event.variantExternalId}`;
  if (event.productExternalId) return `product:${event.productExternalId}`;
  return null;
}

export function buildRawProducts(events: JourneyEvent[]): SessionProductAggregate[] {
  const aggregates = new Map<string, SessionProductAggregate>();
  for (const event of events) {
    if (
      event.eventName !== 'PRODUCT_VIEW' &&
      event.eventName !== 'ADD_TO_CART' &&
      event.eventName !== 'REMOVE_FROM_CART'
    ) {
      continue;
    }
    const identityKey = productIdentity(event);
    if (!identityKey) continue;

    const existing = aggregates.get(identityKey);
    const row: SessionProductAggregate = existing ?? {
      identityKey,
      shopifyProductExternalId: event.productExternalId,
      shopifyVariantExternalId: event.variantExternalId,
      productId: null,
      variantId: null,
      resolutionStatus: 'NONE',
      viewCount: 0,
      addToCartCount: 0,
      removeFromCartCount: 0,
      firstSeenAt: event.eventAt,
      lastSeenAt: event.eventAt,
    };

    if (!row.shopifyProductExternalId && event.productExternalId) {
      row.shopifyProductExternalId = event.productExternalId;
    }
    if (event.eventName === 'PRODUCT_VIEW') row.viewCount += 1;
    if (event.eventName === 'ADD_TO_CART') row.addToCartCount += 1;
    if (event.eventName === 'REMOVE_FROM_CART') row.removeFromCartCount += 1;
    if (event.eventAt < row.firstSeenAt) row.firstSeenAt = event.eventAt;
    if (event.eventAt > row.lastSeenAt) row.lastSeenAt = event.eventAt;
    aggregates.set(identityKey, row);
  }
  return [...aggregates.values()].sort((a, b) => a.firstSeenAt.getTime() - b.firstSeenAt.getTime());
}

export function buildRawCollections(events: JourneyEvent[]): SessionCollectionAggregate[] {
  const aggregates = new Map<string, SessionCollectionAggregate>();
  for (const event of events) {
    if (event.eventName !== 'COLLECTION_VIEW' || !event.collectionExternalId) continue;
    const existing = aggregates.get(event.collectionExternalId);
    const row: SessionCollectionAggregate = existing ?? {
      shopifyCollectionExternalId: event.collectionExternalId,
      collectionId: null,
      resolutionStatus: 'NONE',
      viewCount: 0,
      firstSeenAt: event.eventAt,
      lastSeenAt: event.eventAt,
    };
    row.viewCount += 1;
    if (event.eventAt < row.firstSeenAt) row.firstSeenAt = event.eventAt;
    if (event.eventAt > row.lastSeenAt) row.lastSeenAt = event.eventAt;
    aggregates.set(event.collectionExternalId, row);
  }
  return [...aggregates.values()].sort((a, b) => a.firstSeenAt.getTime() - b.firstSeenAt.getTime());
}

export function orderRetryDelayMs(attemptCount: number): number {
  return Math.min(
    ORDER_LINK_BASE_RETRY_MS * 2 ** Math.min(Math.max(attemptCount - 1, 0), 7),
    ORDER_LINK_MAX_RETRY_MS,
  );
}
