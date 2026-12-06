import { createHash } from 'node:crypto';

/**
 * First-party order attribution (AHM-193, 06.4). Pure.
 *
 * The question this answers is "which touch did the Metrico Pixel see before this order, and why does Metrico say that
 * touch won?". It is not provider attribution: ad platforms report their own conversions per ad, and those numbers are
 * never mixed in here.
 *
 * Model LAST_NON_DIRECT: of the touches the visitor had inside the lookback window and before the order, the latest
 * one that is not direct or unknown wins. A visitor who came from an ad on Monday and typed the address on Tuesday is
 * credited to the ad. When every touch is direct, the order is DIRECT_ONLY. No touches means NO_TOUCHES, never a guess.
 */

export const ATTRIBUTION_MODEL = 'LAST_NON_DIRECT';
export const ATTRIBUTION_MODEL_VERSION = 1;
export const ATTRIBUTION_SOURCE = 'METRICO_FIRST_PARTY';
export const DEFAULT_LOOKBACK_DAYS = 7;
export const MAX_LOOKBACK_DAYS = 30;
/** A checkout can finish a few minutes after the order is stamped; a touch inside this grace still counts. */
export const ORDER_CLOCK_GRACE_MS = 10 * 60_000;
const DAY_MS = 86_400_000;
const WEAK_CHANNELS = new Set(['DIRECT', 'UNKNOWN']);

export type ClickIdKind = 'META' | 'GOOGLE' | 'TIKTOK';

/** A touch as it goes into the evidence. Click IDs are reduced to which kinds were present. */
export interface AttributionTouch {
  sessionId: string;
  ordinal: number;
  eventAt: string;
  source: string;
  channel: string | null;
  provider: string | null;
  paid: boolean | null;
  basis: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  clickIdKinds: ClickIdKind[];
  campaignExternalId: string | null;
  adGroupExternalId: string | null;
  adExternalId: string | null;
}

/** The raw shape read from a stored session touch. */
export interface StoredTouch {
  sessionId: string;
  ordinal: number;
  eventAt: Date;
  source: string;
  acquisitionChannel: string | null;
  acquisitionProvider: string | null;
  acquisitionBasis: string | null;
  acquisitionPaid: boolean | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  metaClickId: string | null;
  googleClickId: string | null;
  googleBraidedClickId: string | null;
  googleWebBraidedClickId: string | null;
  tiktokClickId: string | null;
  metaCampaignExternalId: string | null;
  metaAdSetExternalId: string | null;
  metaAdExternalId: string | null;
  tiktokCampaignExternalId: string | null;
  tiktokAdGroupExternalId: string | null;
  tiktokAdExternalId: string | null;
}

/** Keep what explains the result and drop the click IDs themselves. */
export function toEvidenceTouch(touch: StoredTouch): AttributionTouch {
  const clickIdKinds: ClickIdKind[] = [];
  if (touch.metaClickId) clickIdKinds.push('META');
  if (touch.googleClickId || touch.googleBraidedClickId || touch.googleWebBraidedClickId) clickIdKinds.push('GOOGLE');
  if (touch.tiktokClickId) clickIdKinds.push('TIKTOK');
  return {
    sessionId: touch.sessionId,
    ordinal: touch.ordinal,
    eventAt: touch.eventAt.toISOString(),
    source: touch.source,
    channel: touch.acquisitionChannel,
    provider: touch.acquisitionProvider,
    paid: touch.acquisitionPaid,
    basis: touch.acquisitionBasis,
    utmSource: touch.utmSource,
    utmMedium: touch.utmMedium,
    utmCampaign: touch.utmCampaign,
    clickIdKinds,
    campaignExternalId: touch.metaCampaignExternalId ?? touch.tiktokCampaignExternalId,
    adGroupExternalId: touch.metaAdSetExternalId ?? touch.tiktokAdGroupExternalId,
    adExternalId: touch.metaAdExternalId ?? touch.tiktokAdExternalId,
  };
}

export type AttributionState = 'ATTRIBUTED' | 'DIRECT_ONLY' | 'NO_TOUCHES';

export interface OrderAttributionResult {
  model: typeof ATTRIBUTION_MODEL;
  modelVersion: number;
  source: typeof ATTRIBUTION_SOURCE;
  lookbackDays: number;
  orderPlacedAt: string;
  state: AttributionState;
  channel: string | null;
  provider: string | null;
  paid: boolean | null;
  basis: string | null;
  /** The touches that were inside the window, oldest first. */
  touches: AttributionTouch[];
  /** Index into `touches` of the winner, or null. */
  winningIndex: number | null;
  inputHash: string;
}

const compareTouches = (a: AttributionTouch, b: AttributionTouch) =>
  a.eventAt === b.eventAt ? (a.sessionId === b.sessionId ? a.ordinal - b.ordinal : a.sessionId.localeCompare(b.sessionId)) : a.eventAt < b.eventAt ? -1 : 1;

export function clampLookbackDays(days: number | undefined): number {
  if (days === undefined || !Number.isFinite(days)) return DEFAULT_LOOKBACK_DAYS;
  return Math.min(MAX_LOOKBACK_DAYS, Math.max(1, Math.trunc(days)));
}

export function attributionWindow(orderPlacedAt: Date, lookbackDays: number) {
  return { from: new Date(orderPlacedAt.getTime() - lookbackDays * DAY_MS), to: new Date(orderPlacedAt.getTime() + ORDER_CLOCK_GRACE_MS) };
}

export function computeOrderAttribution(input: { orderPlacedAt: Date; lookbackDays?: number; touches: StoredTouch[] }): OrderAttributionResult {
  const lookbackDays = clampLookbackDays(input.lookbackDays);
  const { from, to } = attributionWindow(input.orderPlacedAt, lookbackDays);
  const inWindow = input.touches
    .filter((touch) => touch.eventAt >= from && touch.eventAt <= to)
    .map(toEvidenceTouch)
    .sort(compareTouches);

  let winningIndex: number | null = null;
  for (let i = inWindow.length - 1; i >= 0; i -= 1) {
    if (!WEAK_CHANNELS.has(inWindow[i]!.channel ?? 'UNKNOWN')) {
      winningIndex = i;
      break;
    }
  }
  let state: AttributionState = 'NO_TOUCHES';
  if (inWindow.length > 0) {
    state = winningIndex === null ? 'DIRECT_ONLY' : 'ATTRIBUTED';
    // All-direct journeys still point at the latest touch, so the evidence shows what was seen.
    if (winningIndex === null) winningIndex = inWindow.length - 1;
  }
  const winner = winningIndex === null ? null : inWindow[winningIndex]!;
  const orderPlacedAt = input.orderPlacedAt.toISOString();
  const inputHash = createHash('sha256')
    .update(JSON.stringify([ATTRIBUTION_MODEL, ATTRIBUTION_MODEL_VERSION, lookbackDays, orderPlacedAt, inWindow]))
    .digest('hex');
  return {
    model: ATTRIBUTION_MODEL,
    modelVersion: ATTRIBUTION_MODEL_VERSION,
    source: ATTRIBUTION_SOURCE,
    lookbackDays,
    orderPlacedAt,
    state,
    channel: winner?.channel ?? null,
    provider: winner?.provider ?? null,
    paid: winner?.paid ?? null,
    basis: winner?.basis ?? null,
    touches: inWindow,
    winningIndex,
    inputHash,
  };
}

export type VersionReason = 'INITIAL' | 'LATE_TOUCH' | 'CHANGED_INPUT';

/**
 * Why a new version was written. LATE_TOUCH: a touch is in the new evidence that the previous version did not have,
 * which is what happens when a delayed event arrives. Anything else (a touch removed, the order time corrected) is
 * CHANGED_INPUT.
 */
export function versionReason(previous: Pick<OrderAttributionResult, 'touches'> | null, next: Pick<OrderAttributionResult, 'touches'>): VersionReason {
  if (!previous) return 'INITIAL';
  // Ordinals shift when an earlier touch arrives late, so a touch is identified by its session and time.
  const key = (t: AttributionTouch) => `${t.sessionId}:${t.eventAt}`;
  const before = new Set(previous.touches.map(key));
  return next.touches.some((touch) => !before.has(key(touch))) ? 'LATE_TOUCH' : 'CHANGED_INPUT';
}
