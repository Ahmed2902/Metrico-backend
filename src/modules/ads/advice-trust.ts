import { pixelHealthService, type PixelHealthService } from '../pixel/index.js';
import { syncHealth } from '../usage-budget/index.js';
import { prisma } from '../../lib/prisma.js';
import { unknownMoney, type RecommendationDraft } from '../intelligence/index.js';
import { ADS_DECISION_CONFIG, type AdsDecisionConfig } from './ads-decision.config.js';
import type { AdsProvider } from './ads-labels.js';

/**
 * Whether the numbers behind ad advice can be trusted (AHM-255). Metrico's own pixel credits the orders, so its health counts for
 * every platform; the platform's event delivery and the ad account's sync count for that platform alone. Never guesses: a platform
 * with no live destination or too few orders has no delivery verdict, which is said, not treated as healthy or broken.
 */
export type AdviceTrustLevel = 'TRUSTED' | 'DEGRADED' | 'UNTRUSTED';

export interface TrustReason {
  code: string;
  level: 'DEGRADED' | 'UNTRUSTED';
  message: string;
}

export interface DeliveryTrustInput {
  state: string;
  shopifyOrders: number;
  accepted: number;
  waiting: number;
  failed: number;
  excluded: number;
  notQueued: number;
  finished: number;
  failureRate: number | null;
  late: number;
}

export interface TrustInput {
  provider: AdsProvider;
  label: string;
  delivery: DeliveryTrustInput | null;
  pixel: { status: string; ageHours: number | null; rollupFailed: boolean } | null;
  connection: { status: string; freshness: 'FRESH' | 'STALE' | 'NEVER_SYNCED' } | null;
}

export interface AdviceTrust {
  provider: AdsProvider;
  label: string;
  level: AdviceTrustLevel;
  /** False when the platform's event delivery could not be judged (no live destination, or too few orders). The level then rests on the other checks. */
  deliveryKnown: boolean;
  /** Share of the orders Metrico meant to send that the platform acknowledged or still has in flight. Null when unknown. */
  seenShare: number | null;
  /** Orders in the delivery read, after leaving out the ones Metrico chose not to send. */
  ordersCompared: number | null;
  acceptedOrders: number | null;
  reasons: TrustReason[];
}

const pct = (value: number) => `${Math.round(value * 100)}%`;

/** The verdict for one platform from the facts read. Pure. */
export function adviceTrustFrom(input: TrustInput, config: AdsDecisionConfig['trust'] = ADS_DECISION_CONFIG.trust): AdviceTrust {
  const reasons: TrustReason[] = [];
  const { label } = input;

  if (input.connection?.status === 'REAUTH_REQUIRED') {
    reasons.push({ code: 'AD_ACCOUNT_REAUTH_REQUIRED', level: 'UNTRUSTED', message: `Reconnect ${label}: Metrico can no longer read its spend, so budgets would be judged on old numbers.` });
  } else if (input.connection?.status === 'ACTIVE' && input.connection.freshness === 'STALE') {
    reasons.push({ code: 'AD_ACCOUNT_SYNC_STALE', level: 'DEGRADED', message: `${label} spend has not synced for more than a day, so the latest numbers may be missing.` });
  }

  if (input.pixel) {
    if (input.pixel.status === 'PROVISIONING') reasons.push({ code: 'PIXEL_PROVISIONING', level: 'DEGRADED', message: 'The Metrico pixel is still being set up, so few orders can be credited to ads yet.' });
    else if (input.pixel.status !== 'ACTIVE') reasons.push({ code: 'PIXEL_UNAVAILABLE', level: 'UNTRUSTED', message: `The Metrico pixel is ${input.pixel.status.toLowerCase().replaceAll('_', ' ')}, so Metrico cannot credit orders to ads.` });
    else if (input.pixel.rollupFailed) reasons.push({ code: 'PIXEL_ROLLUP_FAILED', level: 'UNTRUSTED', message: 'Metrico could not finish crediting orders to ads (the pixel attribution rollup reports an error).' });
    else if (input.pixel.ageHours !== null && input.pixel.ageHours > config.pixelStaleHours) reasons.push({ code: 'PIXEL_STALE', level: 'DEGRADED', message: `The Metrico pixel has seen no event for ${Math.round(input.pixel.ageHours)} hours, so recent orders may not be credited.` });
  }

  let seenShare: number | null = null;
  let ordersCompared: number | null = null;
  let acceptedOrders: number | null = null;
  let deliveryKnown = false;
  const d = input.delivery;
  if (d && d.state === 'LIVE') {
    const meant = d.shopifyOrders - d.excluded;
    ordersCompared = meant;
    acceptedOrders = d.accepted;
    const none = meant >= 5 && d.accepted === 0 && d.waiting < meant * 0.5;
    if (meant >= config.minOrders || none) {
      deliveryKnown = true;
      seenShare = meant > 0 ? Math.round(((d.accepted + d.waiting) / meant) * 1000) / 1000 : null;
      if (none) reasons.push({ code: 'DELIVERY_NO_PURCHASES', level: 'UNTRUSTED', message: `${label} acknowledged none of the ${meant} orders sent to it. Fix event delivery before changing budgets.` });
      else if (seenShare !== null && seenShare < config.untrustedBelowSeenShare) reasons.push({ code: 'DELIVERY_GAP', level: 'UNTRUSTED', message: `${label} saw ${pct(seenShare)} of your orders. Fix event delivery before changing budgets.` });
      else if (seenShare !== null && seenShare < config.degradedBelowSeenShare) reasons.push({ code: 'DELIVERY_GAP', level: 'DEGRADED', message: `${label} saw ${pct(seenShare)} of your orders, so its optimisation has less to learn from.` });
      if (d.finished >= 20 && d.failureRate !== null && d.failureRate >= config.degradedFailureRate) reasons.push({ code: 'DELIVERY_FAILURES', level: 'DEGRADED', message: `${pct(d.failureRate)} of purchase events to ${label} failed.` });
      if (d.accepted >= 10 && d.late / d.accepted >= config.degradedLateShare) reasons.push({ code: 'DELIVERY_LATE', level: 'DEGRADED', message: `${pct(d.late / d.accepted)} of purchases reached ${label} more than 24 hours late.` });
    }
  }

  const level: AdviceTrustLevel = reasons.some((r) => r.level === 'UNTRUSTED') ? 'UNTRUSTED' : reasons.length > 0 ? 'DEGRADED' : 'TRUSTED';
  return { provider: input.provider, label, level, deliveryKnown, seenShare, ordersCompared, acceptedOrders, reasons };
}

/** Lowers the confidence of a decision made on degraded tracking and says why. Other levels are returned as they are. */
export function applyAdviceTrust<T extends RecommendationDraft>(draft: T, trust: AdviceTrust | undefined, config: AdsDecisionConfig['trust'] = ADS_DECISION_CONFIG.trust): T {
  if (!trust || trust.level !== 'DEGRADED') return draft;
  const message = trust.reasons.map((r) => r.message).join(' ');
  return {
    ...draft,
    confidenceScore: Math.round(Math.max(0.3, draft.confidenceScore * config.degradedConfidenceFactor) * 100) / 100,
    evidenceQuality: draft.evidenceQuality === 'HIGH' ? 'MEDIUM' : draft.evidenceQuality,
    limitations: [...draft.limitations, { code: 'TRACKING_DEGRADED', message: `Tracking for ${trust.label} is not fully healthy: ${message}` }],
  };
}

export interface TrackingGateContext {
  /** Cut or scale decisions this platform's campaigns would have had, held back because tracking is untrusted. */
  heldDecisions: number;
  window: { currentStart: Date; currentEnd: Date; previousStart: Date; previousEnd: Date };
}

const TRACKING_RULE_VERSION = '1';

/**
 * One decision in place of the cut and scale decisions for a platform whose tracking cannot be trusted: fix the signal first.
 * The amount stays Unknown, and the text carries no amounts, so a Viewer may read it.
 */
export function trackingUntrustedDraft(trust: AdviceTrust, context: TrackingGateContext): RecommendationDraft {
  const reasons = trust.reasons.filter((r) => r.level === 'UNTRUSTED');
  const first = reasons[0]!;
  const held = context.heldDecisions;
  const holding = held > 0 ? `Metrico is holding back ${held} cut or scale ${held === 1 ? 'decision' : 'decisions'} on ${trust.label} campaigns until this is fixed.` : `Metrico will not suggest cuts or budget raises on ${trust.label} campaigns until this is fixed.`;
  const action =
    first.code === 'AD_ACCOUNT_REAUTH_REQUIRED'
      ? `Reconnect ${trust.label} in Integrations today. ${holding}`
      : first.code === 'PIXEL_UNAVAILABLE' || first.code === 'PIXEL_ROLLUP_FAILED'
        ? `Check that the Metrico pixel is installed and active on your store, then place a test order. ${holding}`
        : `Reconnect ${trust.label} and send a test purchase today, then confirm the ${trust.ordersCompared ?? 'last week’s'} orders reach it. ${holding}`;
  return {
    ruleId: 'ads_tracking_untrusted',
    ruleVersion: TRACKING_RULE_VERSION,
    category: 'ATTRIBUTION_HEALTH',
    severity: 'HIGH',
    entityType: 'STORE',
    entityId: null,
    externalEntityId: trust.provider,
    entityName: trust.label,
    attributionPrecision: 'SHOPIFY_COMMERCE',
    title: `Fix tracking for ${trust.label} before changing its budgets`,
    summary: `${reasons.map((r) => r.message).join(' ')} ${holding}`,
    suggestedAction: action,
    impactScore: 0.7,
    confidenceScore: 0.9,
    urgencyScore: 0.8,
    evidenceQuality: 'HIGH',
    limitations: [{ code: 'DELIVERY_NOT_ATTRIBUTION', message: 'These are Metrico delivery records. A platform acknowledging a purchase does not mean it matched a person or credited an ad.' }],
    observationStart: context.window.currentStart,
    observationEnd: context.window.currentEnd,
    comparisonStart: context.window.previousStart,
    comparisonEnd: context.window.previousEnd,
    evidence: {
      source: 'CONVERSION_DELIVERY',
      shopifyOrders: trust.ordersCompared,
      accepted: trust.acceptedOrders,
      gapRate: trust.seenShare === null ? null : Math.round((1 - trust.seenShare) * 1000) / 1000,
      heldDecisions: held,
    },
    decision: {
      action: 'FIX_TRACKING',
      target: { type: 'AD_ACCOUNT', id: trust.provider, name: trust.label },
      moneyAtStake: unknownMoney(`Budget decisions for ${trust.label} are on hold, so what the wrong numbers would cost cannot be priced.`),
      because: [{ domain: 'TRACKING', summary: first.message, evidenceKeys: ['shopifyOrders', 'accepted', 'gapRate'] }],
      reviewAfterDays: 3,
    },
  };
}

/**
 * What this file needs from the event delivery read. Delivery health already imports from ads (for platform labels), so ads cannot
 * import it back: the process that runs findings hands the reader over at start-up (`useDeliveryHealth`).
 */
export interface DeliveryHealthReader {
  read(
    storeId: string,
    query: { days: number },
  ): Promise<{
    providers: Array<{
      provider: string;
      state: string;
      purchaseGap: { shopifyOrders: number; accepted: number; waiting: number; failed: number; excluded: number; notQueued: number };
      purchases: { finished: number; failureRate: number | null; late: number };
    }>;
  }>;
}

const LABELS: Record<AdsProvider, string> = { META: 'Meta', TIKTOK: 'TikTok', GOOGLE_ADS: 'Google Ads' };
const HOUR_MS = 3_600_000;

export class AdviceTrustService {
  constructor(
    private delivery: DeliveryHealthReader | null = null,
    private readonly pixel: Pick<PixelHealthService, 'read'> = pixelHealthService,
    private readonly connections: (storeId: string) => Promise<Array<{ provider: string; status: string; lastSyncedAt: Date | null }>> = (storeId) =>
      prisma.adConnection.findMany({ where: { storeId }, select: { provider: true, status: true, lastSyncedAt: true } }),
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Hands over the delivery health reader. Called once at start-up by the process that generates findings. */
  useDeliveryHealth(reader: DeliveryHealthReader): this {
    this.delivery = reader;
    return this;
  }

  /** The trust verdict for each platform the store has an ad connection or delivery destination for. */
  async forStore(storeId: string, config: AdsDecisionConfig['trust'] = ADS_DECISION_CONFIG.trust): Promise<Map<AdsProvider, AdviceTrust>> {
    const now = this.now();
    if (!this.delivery) throw new Error('Event delivery health is not wired into the ad advice gate');
    const [delivery, pixel, connections] = await Promise.all([this.delivery.read(storeId, { days: config.deliveryDays }), this.pixel.read(storeId), this.connections(storeId)]);
    const pixelInput = {
      status: pixel.installation.status as string,
      ageHours: pixel.installation.lastEventAt ? (now.getTime() - pixel.installation.lastEventAt.getTime()) / HOUR_MS : null,
      rollupFailed: Boolean(pixel.attributionRollup.lastError),
    };
    const out = new Map<AdsProvider, AdviceTrust>();
    for (const provider of delivery.providers) {
      const p = provider.provider as AdsProvider;
      const connection = connections.find((c) => c.provider === p);
      out.set(
        p,
        adviceTrustFrom(
          {
            provider: p,
            label: LABELS[p],
            delivery: { state: provider.state, shopifyOrders: provider.purchaseGap.shopifyOrders, accepted: provider.purchaseGap.accepted, waiting: provider.purchaseGap.waiting, failed: provider.purchaseGap.failed, excluded: provider.purchaseGap.excluded, notQueued: provider.purchaseGap.notQueued, finished: provider.purchases.finished, failureRate: provider.purchases.failureRate, late: provider.purchases.late },
            pixel: pixelInput,
            connection: connection ? { status: connection.status, freshness: syncHealth(connection.lastSyncedAt, now).freshness } : null,
          },
          config,
        ),
      );
    }
    return out;
  }

  async forProvider(storeId: string, provider: AdsProvider): Promise<AdviceTrust | undefined> {
    return (await this.forStore(storeId)).get(provider);
  }
}

export const adviceTrustService = new AdviceTrustService();
