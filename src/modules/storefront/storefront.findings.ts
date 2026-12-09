/**
 * Storefront funnel findings (AHM-236, 06b.2). Pure: funnel reads in, rule drafts out.
 *
 * Two rules, both on what the Metrico Pixel observed and both on complete days only:
 *  - checkout drop-off spike: the last 3 days lose clearly more checkouts than the 14 days before them;
 *  - a source with plenty of sessions and no purchase at all, while the store's other sources do convert.
 * Observed behaviour shows where the funnel changes, not why.
 */
import { moneyRange, unknownMoney, type DecisionDraft, type RecommendationDraft, type RecommendationLimitation } from '../intelligence/index.js';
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
/**
 * The low end of a storefront amount is half the estimate. Two reasons, both stated in the basis: the newest days can look
 * worse until their orders are linked, and a source may convert below the store's average.
 */
export const STOREFRONT_LOW_END_SHARE = 0.5;

/** What one order leaves before ad spend, so lost orders can be priced. Null when the contribution is not known. */
export interface OrderEconomics {
  currency: string;
  contributionPerOrder: number;
  /** PARTIAL when some orders have no known cost, so the figure is the known part and understates. */
  state: 'KNOWN' | 'PARTIAL';
  days: number;
}

export interface StorefrontFindingInput {
  /** Complete days, oldest first, covering at least the recent and baseline windows. */
  days: FunnelDay[];
  /** The same baseline period grouped by source. */
  sources: FunnelSourceGroup[];
  range: { from: string; to: string };
  economics?: OrderEconomics | null;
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

const WEEK = 7;
const orderWording = (e: OrderEconomics) => `${Math.round(e.contributionPerOrder)} ${e.currency} left per order after product cost, shipping and fees (last ${e.days} days)`;

function pricedOrNot(economics: OrderEconomics | null | undefined, lostOrdersPerWeek: number, haircutReason: string, how: string): NonNullable<DecisionDraft['moneyAtStake']> {
  if (!economics) return unknownMoney('What one order leaves after its costs is not known yet, so the lost orders cannot be priced. Fill in your product costs.');
  if (economics.contributionPerOrder <= 0) return unknownMoney('Orders currently leave nothing after product cost, shipping and fees, so lost orders cannot be priced.');
  const expected = Math.round(lostOrdersPerWeek * economics.contributionPerOrder);
  return moneyRange({
    low: Math.round(expected * STOREFRONT_LOW_END_SHARE),
    expected,
    high: expected,
    currency: economics.currency,
    horizonDays: WEEK,
    partial: economics.state === 'PARTIAL',
    basis: `${how} × ${orderWording(economics)}. The low end is half of that: ${haircutReason}.`,
  });
}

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
        const lostPerWeek = (recentStarts / SPIKE_RECENT_DAYS) * WEEK * points;
        drafts.push({
          ...base,
          ruleId: 'storefront_checkout_dropoff_spike',
          externalEntityId: null,
          severity: points >= 0.3 ? 'HIGH' : 'MEDIUM',
          title: 'More shoppers are leaving at checkout',
          summary: `${pct(recent.checkoutDropOff)} of the checkouts started in the last ${SPIKE_RECENT_DAYS} days did not reach a purchase, against ${pct(baseline.checkoutDropOff)} over the ${SPIKE_BASELINE_DAYS} days before.`,
          suggestedAction: `Test a purchase through checkout now and fix what fails: payment methods, shipping options and discount codes changed or broke in the last ${SPIKE_RECENT_DAYS} days. About ${lostPerWeek.toFixed(1)} extra orders a week are walking away at ${pct(recent.checkoutDropOff)} drop-off versus ${pct(baseline.checkoutDropOff)} before.`,
          decision: {
            action: 'FIX_CHECKOUT',
            moneyAtStake: pricedOrNot(input.economics, lostPerWeek, 'the newest days can look worse until their orders are linked to sessions', `${lostPerWeek.toFixed(1)} extra orders a week lost (${recentStarts} checkouts in ${SPIKE_RECENT_DAYS} days ≈ ${Math.round((recentStarts / SPIKE_RECENT_DAYS) * WEEK)} a week × ${Math.round(points * 100)} points more drop-off)`),
            because: [{ domain: 'FUNNEL', summary: `${pct(recent.checkoutDropOff)} of started checkouts did not purchase in the last ${SPIKE_RECENT_DAYS} days, against ${pct(baseline.checkoutDropOff)} over the ${SPIKE_BASELINE_DAYS} days before.`, evidenceKeys: ['checkoutDropOffRate', 'baselineCheckoutDropOffRate', 'checkoutStartSessions'] }],
            reviewAfterDays: 3,
          },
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
      const otherSessions = input.sources.filter((g) => g !== source).reduce((t, g) => t + g.sessions, 0);
      const storeConversion = otherSessions > 0 ? storePurchases / otherSessions : 0;
      const weeklySessions = (source.sessions / Math.max(1, input.days.length)) * WEEK;
      const lostOrdersPerWeek = weeklySessions * storeConversion;
      drafts.push({
        ...base,
        ruleId: 'storefront_source_sessions_no_purchases',
        externalEntityId: source.key,
        entityName: source.label,
        severity: source.paid && source.sessions >= 300 ? 'MEDIUM' : 'LOW',
        title: `${source.label} sends visitors but no purchases`,
        summary: `${source.label} brought ${source.sessions} sessions in the last ${input.days.length} days, ${source.addToCartSessions} added to cart and ${source.checkoutStartedSessions} started checkout, and none ended in a purchase the pixel could link.`,
        suggestedAction: `Open the landing page ${source.label} sends people to and make the offer match the ad${source.paid ? ', or pause its spend until it does' : ''}: ${source.sessions} sessions in ${input.days.length} days gave ${source.addToCartSessions} add-to-carts and no purchase, while your other sources convert at ${pct(storeConversion)}.`,
        decision: {
          action: 'FIX_LANDING',
          target: { type: 'CHANNEL', id: source.key, name: source.label },
          moneyAtStake: pricedOrNot(input.economics, lostOrdersPerWeek, 'this source may convert below the rest of your traffic', `${source.sessions} sessions in ${input.days.length} days ≈ ${Math.round(weeklySessions)} a week × ${pct(storeConversion)} usual conversion of your other sources`),
          because: [{ domain: 'FUNNEL', summary: `${source.sessions} sessions, ${source.addToCartSessions} added to cart, ${source.checkoutStartedSessions} started checkout, none purchased.`, evidenceKeys: ['sessions', 'addToCartSessions', 'checkoutStartSessions', 'purchaseSessions'] }],
          reviewAfterDays: 7,
        },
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
