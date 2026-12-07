/**
 * Storefront funnel findings (AHM-236, 06b.2). Pure: funnel reads in, rule drafts out.
 *
 * Two rules, both on what the Metrico Pixel observed and both on complete days only:
 *  - checkout drop-off spike: the last 3 days lose clearly more checkouts than the 14 days before them;
 *  - a source with plenty of sessions and no purchase at all, while the store's other sources do convert.
 * Observed behaviour shows where the funnel changes, not why.
 */
import type { RecommendationDraft, RecommendationLimitation } from '../intelligence/index.js';
import type { FunnelDay, FunnelSourceGroup, FunnelStages } from './storefront.model.js';
import { funnelRates } from './storefront.model.js';

export const STOREFRONT_RULE_VERSION = '1';
export const SPIKE_RECENT_DAYS = 3;
export const SPIKE_BASELINE_DAYS = 14;
export const MIN_RECENT_CHECKOUTS = 20;
export const MIN_BASELINE_CHECKOUTS = 60;
export const SPIKE_POINTS = 0.15;
export const SPIKE_FLOOR = 0.4;
export const MIN_SOURCE_SESSIONS = 100;
export const MIN_STORE_PURCHASES = 10;

export interface StorefrontFindingInput {
  /** Complete days, oldest first, covering at least the recent and baseline windows. */
  days: FunnelDay[];
  /** The same baseline period grouped by source. */
  sources: FunnelSourceGroup[];
  range: { from: string; to: string };
}

const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const day = (value: string, end = false) => new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z`);
const pct = (value: number) => `${Math.round(value * 100)}%`;

const sum = (days: FunnelDay[]): FunnelStages =>
  days.reduce(
    (t, d) => ({
      sessions: t.sessions + d.sessions, productViewSessions: t.productViewSessions + d.productViewSessions, addToCartSessions: t.addToCartSessions + d.addToCartSessions,
      cartViewSessions: t.cartViewSessions + d.cartViewSessions, checkoutStartedSessions: t.checkoutStartedSessions + d.checkoutStartedSessions,
      checkoutCompletedSessions: t.checkoutCompletedSessions + d.checkoutCompletedSessions, purchaseSessions: t.purchaseSessions + d.purchaseSessions,
    }),
    { sessions: 0, productViewSessions: 0, addToCartSessions: 0, cartViewSessions: 0, checkoutStartedSessions: 0, checkoutCompletedSessions: 0, purchaseSessions: 0 },
  );

const OBSERVED: RecommendationLimitation = { code: 'OBSERVED_NOT_CAUSAL', message: 'Observed pixel behaviour shows where the funnel changed, not why.' };
const LINK_LAG: RecommendationLimitation = { code: 'ORDER_LINK_LAG', message: 'A session can take a little while to be linked to its order, so the newest days can look worse than they are.' };

export function storefrontFindingDrafts(input: StorefrontFindingInput): RecommendationDraft[] {
  const drafts: RecommendationDraft[] = [];
  const base = {
    ruleVersion: STOREFRONT_RULE_VERSION,
    category: 'STOREFRONT_FUNNEL' as const,
    entityType: 'STORE' as const,
    entityId: null,
    attributionPrecision: 'FIRST_PARTY_OBSERVED' as const,
    comparisonStart: null,
    comparisonEnd: null,
  };

  // 1. Checkout drop-off spike against the days just before.
  const ordered = [...input.days].sort((a, b) => a.date.localeCompare(b.date));
  if (ordered.length >= SPIKE_RECENT_DAYS + SPIKE_BASELINE_DAYS) {
    const recentDays = ordered.slice(-SPIKE_RECENT_DAYS);
    const baselineDays = ordered.slice(-(SPIKE_RECENT_DAYS + SPIKE_BASELINE_DAYS), -SPIKE_RECENT_DAYS);
    const recent = funnelRates(sum(recentDays));
    const baseline = funnelRates(sum(baselineDays));
    const recentStarts = sum(recentDays).checkoutStartedSessions;
    const baselineStarts = sum(baselineDays).checkoutStartedSessions;
    if (recentStarts >= MIN_RECENT_CHECKOUTS && baselineStarts >= MIN_BASELINE_CHECKOUTS && recent.checkoutDropOff !== null && baseline.checkoutDropOff !== null) {
      const points = recent.checkoutDropOff - baseline.checkoutDropOff;
      if (recent.checkoutDropOff >= SPIKE_FLOOR && points >= SPIKE_POINTS) {
        drafts.push({
          ...base,
          ruleId: 'storefront_checkout_dropoff_spike',
          externalEntityId: null,
          severity: points >= 0.3 ? 'HIGH' : 'MEDIUM',
          title: 'More shoppers are leaving at checkout',
          summary: `${pct(recent.checkoutDropOff)} of the checkouts started in the last ${SPIKE_RECENT_DAYS} days did not reach a purchase, against ${pct(baseline.checkoutDropOff)} over the ${SPIKE_BASELINE_DAYS} days before.`,
          suggestedAction: 'Check checkout, payment methods and shipping options for something that changed, then compare again after the next daily sync.',
          impactScore: clamp01(points * 2),
          confidenceScore: 0.7,
          urgencyScore: 0.7,
          evidenceQuality: 'MEDIUM',
          limitations: [OBSERVED, LINK_LAG],
          observationStart: day(recentDays[0]!.date),
          observationEnd: day(recentDays[recentDays.length - 1]!.date, true),
          evidence: {
            source: 'STOREFRONT_FUNNEL',
            checkoutDropOffRate: round(recent.checkoutDropOff),
            baselineCheckoutDropOffRate: round(baseline.checkoutDropOff),
            checkoutStartSessions: recentStarts,
            baselineCheckoutStartSessions: baselineStarts,
            changes: { checkoutDropOffRate: round(points) },
          },
        });
      }
    }
  }

  // 2. A source with sessions and not a single purchase, while the store's purchases are being linked at all.
  const storePurchases = input.sources.reduce((s, g) => s + g.purchaseSessions, 0);
  if (storePurchases >= MIN_STORE_PURCHASES) {
    for (const source of input.sources) {
      if (source.channel === null || source.channel === 'UNKNOWN') continue;
      if (source.sessions < MIN_SOURCE_SESSIONS || source.purchaseSessions !== 0) continue;
      drafts.push({
        ...base,
        ruleId: 'storefront_source_sessions_no_purchases',
        externalEntityId: source.key,
        entityName: source.label,
        severity: source.paid && source.sessions >= 300 ? 'MEDIUM' : 'LOW',
        title: `${source.label} sends visitors but no purchases`,
        summary: `${source.label} brought ${source.sessions} sessions in the last ${input.days.length} days, ${source.addToCartSessions} added to cart and ${source.checkoutStartedSessions} started checkout, and none ended in a purchase the pixel could link.`,
        suggestedAction: 'Check where this traffic lands and whether the offer matches it, before sending more of it.',
        impactScore: clamp01(source.sessions / 500),
        confidenceScore: 0.6,
        urgencyScore: 0.4,
        evidenceQuality: 'MEDIUM',
        limitations: [OBSERVED, { code: 'PURCHASES_NEED_LINKED_SESSION', message: 'A purchase counts only when the pixel linked it to the session. Visitors who bought later, on another device or without measurement permission are not counted here.' }],
        observationStart: day(input.range.from),
        observationEnd: day(input.range.to, true),
        evidence: { source: 'STOREFRONT_FUNNEL', sessions: source.sessions, addToCartSessions: source.addToCartSessions, checkoutStartSessions: source.checkoutStartedSessions, purchaseSessions: 0, storePurchaseSessions: storePurchases },
      });
    }
  }
  return drafts;
}
