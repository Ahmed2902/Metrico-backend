/**
 * Event delivery findings (AHM-235, 06b.1). Pure: one delivery read in, rule drafts out.
 *
 * "Before blaming the ads, check whether the purchase signal arrived." Each rule is per platform, only for a platform
 * that is sending live, and only on enough orders or events to mean something. Delivery counts are Metrico's records;
 * a platform accepting an event does not prove attribution, and the drafts say so.
 */
import { unknownMoney, type DecisionDraft, type RecommendationDraft, type RecommendationLimitation } from '../intelligence/index.js';
import type { DeliveryCell, DeliveryProvider, ProviderState, PurchaseGap } from './delivery-health.model.js';

export const DELIVERY_RULE_VERSION = '1';
export const MIN_PREVIOUS_PURCHASES = 10;
export const PURCHASE_DROP_RATIO = 0.6;
export const MIN_ORDERS_FOR_ABSENCE = 5;
export const MIN_ORDERS_FOR_GAP = 20;
export const GAP_THRESHOLD = 0.3;
export const MIN_FINISHED_FOR_FAILURE = 20;
export const MIN_FAILED = 5;
export const FAILURE_RATE_FLOOR = 0.1;
export const FAILURE_RISE_POINTS = 0.05;
export const LATE_SHARE = 0.2;
export const MIN_ACCEPTED_FOR_LATE = 10;

export interface DeliveryFindingProvider {
  provider: DeliveryProvider;
  displayLabel: string;
  state: ProviderState;
  purchases: DeliveryCell;
  purchaseGap: PurchaseGap;
  previous: { purchases: DeliveryCell; purchaseGap: PurchaseGap } | null;
}

export interface DeliveryFindingInput {
  range: { from: string; to: string };
  previousRange: { from: string; to: string } | null;
  providers: DeliveryFindingProvider[];
}

const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const day = (value: string, end = false) => new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z`);
const pct = (value: number) => `${Math.round(value * 100)}%`;

const NOT_ATTRIBUTION: RecommendationLimitation = {
  code: 'DELIVERY_NOT_ATTRIBUTION',
  message: 'These are Metrico delivery records. A platform acknowledging a purchase does not mean it matched a person or credited an ad.',
};

/** A tracking fix. The amount stays Unknown: a broken signal costs through worse ad learning, which has no figure of its own. */
function trackingDecision(provider: DeliveryProvider, label: string, summary: string, keys: string[]): DecisionDraft {
  return {
    action: 'FIX_TRACKING',
    // The provider is the target id: two platforms with a broken signal are two decisions, not one.
    target: { type: 'AD_ACCOUNT', id: provider, name: label },
    moneyAtStake: unknownMoney(`A broken purchase signal makes ${label} optimise on less data. What that costs cannot be priced from the delivery numbers alone.`),
    because: [{ domain: 'TRACKING', summary, evidenceKeys: keys }],
    reviewAfterDays: 3,
  };
}

export function deliveryFindingDrafts(input: DeliveryFindingInput): RecommendationDraft[] {
  const drafts: RecommendationDraft[] = [];
  for (const p of input.providers) {
    // Only a platform that is actually sending can be failing to send.
    if (p.state !== 'LIVE') continue;
    const base = {
      ruleVersion: DELIVERY_RULE_VERSION,
      category: 'ATTRIBUTION_HEALTH' as const,
      entityType: 'STORE' as const,
      entityId: null,
      externalEntityId: p.provider,
      entityName: p.displayLabel,
      attributionPrecision: 'SHOPIFY_COMMERCE' as const,
      limitations: [NOT_ATTRIBUTION],
      observationStart: day(input.range.from),
      observationEnd: day(input.range.to, true),
      comparisonStart: input.previousRange ? day(input.previousRange.from) : null,
      comparisonEnd: input.previousRange ? day(input.previousRange.to, true) : null,
    };
    const { purchases, purchaseGap: gap, previous } = p;
    const evidenceBase = { source: 'CONVERSION_DELIVERY', accepted: purchases.accepted, failed: purchases.failed, waiting: gap.waiting, shopifyOrders: gap.shopifyOrders };

    // 1. A platform that has received no purchases although the store had orders.
    const none = gap.shopifyOrders >= MIN_ORDERS_FOR_ABSENCE && purchases.accepted === 0 && gap.waiting < gap.shopifyOrders * 0.5;
    if (none) {
      drafts.push({
        ...base,
        ruleId: 'delivery_platform_no_purchases',
        severity: gap.shopifyOrders >= 20 ? 'CRITICAL' : 'HIGH',
        title: `${p.displayLabel} has received no purchases`,
        summary: `The store had ${gap.shopifyOrders} orders in this period and ${p.displayLabel} acknowledged none of them. Its ads cannot learn from purchases it never receives.`,
        suggestedAction: `Reconnect ${p.displayLabel} and send a test purchase today: it acknowledged 0 of ${gap.shopifyOrders} orders this period. Do not judge its ads until purchases arrive.`,
        decision: trackingDecision(p.provider, p.displayLabel, `${p.displayLabel} acknowledged none of ${gap.shopifyOrders} orders.`, ['accepted', 'shopifyOrders']),
        impactScore: clamp01(gap.shopifyOrders / 30),
        confidenceScore: 0.9,
        urgencyScore: 0.9,
        evidenceQuality: 'HIGH',
        comparisonStart: null,
        comparisonEnd: null,
        evidence: { ...evidenceBase, gapRate: gap.gapRate, failedOrders: gap.failed, notQueuedOrders: gap.notQueued, excludedOrders: gap.excluded },
      });
    }

    // 2. Purchase events dropped against the previous period while the store's orders held up.
    if (!none && previous && previous.purchases.accepted >= MIN_PREVIOUS_PURCHASES && purchases.accepted > 0) {
      const eventRatio = purchases.accepted / previous.purchases.accepted;
      const orderRatio = previous.purchaseGap.shopifyOrders > 0 ? gap.shopifyOrders / previous.purchaseGap.shopifyOrders : null;
      if (eventRatio <= PURCHASE_DROP_RATIO && orderRatio !== null && orderRatio >= eventRatio + 0.25) {
        drafts.push({
          ...base,
          ruleId: 'delivery_purchase_events_dropped',
          severity: eventRatio <= 0.3 ? 'HIGH' : 'MEDIUM',
          title: `Fewer purchases are reaching ${p.displayLabel}`,
          summary: `${p.displayLabel} acknowledged ${purchases.accepted} purchases against ${previous.purchases.accepted} in the previous period (${pct(1 - eventRatio)} fewer), while Shopify orders moved from ${previous.purchaseGap.shopifyOrders} to ${gap.shopifyOrders}.`,
          suggestedAction: `Re-enable purchase delivery to ${p.displayLabel} and re-grant any permission that changed: it acknowledged ${purchases.accepted} purchases against ${previous.purchases.accepted} before while your orders held up.`,
          decision: trackingDecision(p.provider, p.displayLabel, `${purchases.accepted} purchases acknowledged against ${previous.purchases.accepted} before.`, ['accepted', 'previousAccepted']),
          impactScore: clamp01(1 - eventRatio),
          confidenceScore: 0.8,
          urgencyScore: 0.7,
          evidenceQuality: 'HIGH',
          evidence: { ...evidenceBase, previousAccepted: previous.purchases.accepted, previousShopifyOrders: previous.purchaseGap.shopifyOrders, changes: { accepted: round(eventRatio - 1), shopifyOrders: round(orderRatio - 1) } },
        });
      }
    }

    // 3. The failure rate is high and rising.
    const baseline = previous?.purchases.failureRate ?? 0;
    if (purchases.finished >= MIN_FINISHED_FOR_FAILURE && purchases.failed >= MIN_FAILED && (purchases.failureRate ?? 0) >= FAILURE_RATE_FLOOR && (purchases.failureRate ?? 0) - baseline >= FAILURE_RISE_POINTS) {
      const topReason = Object.entries(purchases.failedByReason).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'UNSPECIFIED';
      drafts.push({
        ...base,
        ruleId: 'delivery_failure_rate_rising',
        severity: (purchases.failureRate ?? 0) >= 0.3 ? 'HIGH' : 'MEDIUM',
        title: `Purchases are failing to reach ${p.displayLabel}`,
        summary: `${pct(purchases.failureRate!)} of the purchases ${p.displayLabel} finished handling failed, up from ${pct(baseline)} before. The most common reason is ${topReason}.`,
        suggestedAction: `Fix the ${topReason} failure on ${p.displayLabel}: ${purchases.failed} of ${purchases.finished} purchases failed (${pct(purchases.failureRate!)}), up from ${pct(baseline)}. Reconnect it if the reason is a permission or token error.`,
        decision: trackingDecision(p.provider, p.displayLabel, `${pct(purchases.failureRate!)} of purchases failed, mostly ${topReason}.`, ['failureRate', 'topFailureReason']),
        impactScore: clamp01(purchases.failureRate! * 2),
        confidenceScore: 0.85,
        urgencyScore: 0.7,
        evidenceQuality: 'HIGH',
        evidence: { ...evidenceBase, finished: purchases.finished, failureRate: round(purchases.failureRate!), previousFailureRate: previous?.purchases.failureRate ?? null, topFailureReason: topReason },
      });
    }

    // 4. A large part of the store's orders never reached the platform, although some did.
    if (!none && gap.shopifyOrders >= MIN_ORDERS_FOR_GAP && (gap.unexplainedGapRate ?? 0) >= GAP_THRESHOLD && purchases.accepted > 0) {
      drafts.push({
        ...base,
        ruleId: 'delivery_shopify_gap_large',
        severity: gap.unexplainedGapRate! >= 0.5 ? 'HIGH' : 'MEDIUM',
        title: `${p.displayLabel} is missing many of your orders`,
        summary: `${pct(gap.unexplainedGapRate!)} of ${gap.shopifyOrders} Shopify orders either failed to reach ${p.displayLabel} or were never queued for it.`,
        suggestedAction: `Send the ${gap.failed + gap.notQueued} missing orders to ${p.displayLabel} by fixing its setup: ${gap.failed} failed and ${gap.notQueued} were never queued out of ${gap.shopifyOrders} orders. Reconnect it and confirm purchase permission is on.`,
        decision: trackingDecision(p.provider, p.displayLabel, `${pct(gap.unexplainedGapRate!)} of ${gap.shopifyOrders} orders never reached ${p.displayLabel}.`, ['unexplainedGapRate', 'failedOrders', 'notQueuedOrders']),
        impactScore: clamp01(gap.unexplainedGapRate!),
        confidenceScore: 0.75,
        urgencyScore: 0.6,
        evidenceQuality: 'MEDIUM',
        comparisonStart: null,
        comparisonEnd: null,
        evidence: { ...evidenceBase, unexplainedGapRate: gap.unexplainedGapRate, gapRate: gap.gapRate, failedOrders: gap.failed, notQueuedOrders: gap.notQueued, excludedOrders: gap.excluded },
      });
    }

    // 5. Purchases arrive, but late.
    if (purchases.accepted >= MIN_ACCEPTED_FOR_LATE && purchases.late / purchases.accepted >= LATE_SHARE) {
      const share = purchases.late / purchases.accepted;
      drafts.push({
        ...base,
        ruleId: 'delivery_events_late',
        severity: share >= 0.5 ? 'MEDIUM' : 'LOW',
        title: `Purchases are reaching ${p.displayLabel} late`,
        summary: `${pct(share)} of the purchases ${p.displayLabel} acknowledged arrived more than 24 hours after the order. Late signals give its ads less to learn from.`,
        suggestedAction: `Clear the delivery backlog to ${p.displayLabel}: ${pct(share)} of its ${purchases.accepted} acknowledged purchases arrived more than 24 hours late. Retry the queued sends and reconnect it if they keep stalling.`,
        decision: trackingDecision(p.provider, p.displayLabel, `${pct(share)} of acknowledged purchases arrived more than 24 hours late.`, ['late', 'accepted']),
        impactScore: clamp01(share),
        confidenceScore: 0.8,
        urgencyScore: 0.4,
        evidenceQuality: 'HIGH',
        comparisonStart: null,
        comparisonEnd: null,
        evidence: { ...evidenceBase, late: purchases.late, lateShare: round(share), lateAfterHours: 24 },
      });
    }
  }
  return drafts;
}
