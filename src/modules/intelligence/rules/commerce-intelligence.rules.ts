import { wholeUnits } from '../../../lib/suggested-units.js';
import { moneyRange, unknownMoney } from '../findings/decision.js';
import type { DecisionDraft } from '../findings/decision.types.js';
import type {
  CommerceHealthEvidence,
  ProductEvidence,
  RecommendationDraft,
} from '../intelligence.types.js';

const RULE_VERSION = '1';

type InventoryPlanningAssumptions = {
  restockLeadTimeDays: number;
  lowStockThreshold: number;
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function relativeChange(current: number | null, comparison: number | null): number | null {
  if (current === null || comparison === null || comparison === 0) return null;
  return (current - comparison) / Math.abs(comparison);
}

const DAY_MS = 86_400_000;
type CommerceWindow = { currentStart: Date; currentEnd: Date; comparisonStart: Date; comparisonEnd: Date };
const windowDays = (window: CommerceWindow) => Math.max(1, Math.round((window.currentEnd.getTime() - window.currentStart.getTime()) / DAY_MS));
const perWeek = (amount: number, days: number) => Math.round((amount * 7) / days);
const pct = (value: number) => `${Math.round(value * 1000) / 10}%`;
const amountText = (value: number, currency: string | null) => `${Math.round(value).toLocaleString('en-US')}${currency ? ` ${currency}` : ''}`;

/** A weekly amount worked out from the period's own order totals: one known figure. Unknown when the store currency is not known. */
function weeklyMoney(amountForPeriod: number, days: number, currency: string | null, basis: string): NonNullable<DecisionDraft['moneyAtStake']> {
  if (currency === null) return unknownMoney('The store currency is not known here, so the amount cannot be shown.');
  const weekly = perWeek(amountForPeriod, days);
  return moneyRange({ low: weekly, expected: weekly, high: weekly, currency, horizonDays: 7, basis });
}

function pointChange(current: number | null, comparison: number | null): number | null {
  if (current === null || comparison === null) return null;
  return current - comparison;
}

function storeRecommendation(input: {
  ruleId: string;
  title: string;
  summary: string;
  suggestedAction: string;
  decision?: DecisionDraft;
  severity: 'MEDIUM' | 'HIGH';
  confidenceScore: number;
  impactScore: number;
  urgencyScore: number;
  window: { currentStart: Date; currentEnd: Date; comparisonStart: Date; comparisonEnd: Date };
  evidence: Record<string, unknown>;
}): RecommendationDraft {
  return {
    ruleId: input.ruleId,
    ruleVersion: RULE_VERSION,
    category: 'COMMERCE_HEALTH',
    severity: input.severity,
    entityType: 'STORE',
    entityId: null,
    externalEntityId: null,
    title: input.title,
    summary: input.summary,
    suggestedAction: input.suggestedAction,
    ...(input.decision ? { decision: input.decision } : {}),
    impactScore: clamp01(input.impactScore),
    confidenceScore: clamp01(input.confidenceScore),
    urgencyScore: clamp01(input.urgencyScore),
    evidenceQuality: input.confidenceScore >= 0.82 ? 'HIGH' : 'MEDIUM',
    attributionPrecision: 'SHOPIFY_COMMERCE',
    limitations: [],
    observationStart: input.window.currentStart,
    observationEnd: input.window.currentEnd,
    comparisonStart: input.window.comparisonStart,
    comparisonEnd: input.window.comparisonEnd,
    evidence: input.evidence,
  };
}

export function refundRateDeteriorationRule(
  evidence: CommerceHealthEvidence,
  window: CommerceWindow,
  currency: string | null = null,
): RecommendationDraft | null {
  const current = evidence.current.refundRate;
  const comparison = evidence.comparison.refundRate;
  const points = pointChange(current, comparison);
  const relative = relativeChange(current, comparison);
  if (
    evidence.current.orders < 20 ||
    evidence.comparison.orders < 20 ||
    current === null ||
    comparison === null ||
    points === null ||
    current < 0.05 ||
    points < 0.04 ||
    (relative !== null && relative < 0.4)
  ) {
    return null;
  }

  return storeRecommendation({
    ruleId: 'refund_rate_deterioration',
    title: 'Refund pressure increased materially',
    summary: 'Refunded value represents a larger share of observed Shopify order value than in the comparison period.',
    suggestedAction: `List the products with the most refunds this period and pause ads or promotions on them until the cause is fixed: refunds are ${pct(current)} of order value against ${pct(comparison)} before, about ${amountText(perWeek(points * evidence.current.orderValue, windowDays(window)), currency)} a week above your usual level.`,
    decision: {
      action: 'HOLD',
      moneyAtStake: weeklyMoney(points * evidence.current.orderValue, windowDays(window), currency, `${pct(points)} points more refunds than the comparison period × ${amountText(evidence.current.orderValue, currency)} of order value over ${windowDays(window)} days, as a week.`),
      because: [{ domain: 'MARGIN', summary: `Refunded value is ${pct(current)} of order value, up from ${pct(comparison)}.`, evidenceKeys: ['refundRatePointChange', 'current.refundRate', 'comparison.refundRate'] }],
      reviewAfterDays: 14,
    },
    severity: points >= 0.08 ? 'HIGH' : 'MEDIUM',
    confidenceScore: Math.min(0.92, 0.7 + Math.min(evidence.current.orders, evidence.comparison.orders) / 1_000),
    impactScore: Math.max(current, points * 2),
    urgencyScore: 0.55 + points,
    window,
    evidence: {
      source: 'SHOPIFY_COMMERCE',
      current: evidence.current,
      comparison: evidence.comparison,
      refundRatePointChange: points,
      interpretation: 'Observed refund deterioration; no root cause is inferred.',
    },
  });
}

export function discountDependencyDeteriorationRule(
  evidence: CommerceHealthEvidence,
  window: CommerceWindow,
  currency: string | null = null,
): RecommendationDraft | null {
  const current = evidence.current.discountRate;
  const comparison = evidence.comparison.discountRate;
  const points = pointChange(current, comparison);
  if (
    evidence.current.orders < 20 ||
    evidence.comparison.orders < 20 ||
    current === null ||
    comparison === null ||
    points === null ||
    current < 0.1 ||
    points < 0.05
  ) {
    return null;
  }

  return storeRecommendation({
    ruleId: 'discount_dependency_deterioration',
    title: 'Sales are relying more heavily on discounts',
    summary: 'Discount value increased as a share of observed Shopify order value versus the comparison period.',
    suggestedAction: `Stop extending or deepening discounts and bring them back toward ${pct(comparison)} of order value: they are ${pct(current)} now, about ${amountText(perWeek(points * evidence.current.orderValue, windowDays(window)), currency)} a week more given away than before.`,
    decision: {
      action: 'HOLD',
      moneyAtStake: weeklyMoney(points * evidence.current.orderValue, windowDays(window), currency, `${pct(points)} points more discount than the comparison period × ${amountText(evidence.current.orderValue, currency)} of order value over ${windowDays(window)} days, as a week.`),
      because: [{ domain: 'MARGIN', summary: `Discounts are ${pct(current)} of order value, up from ${pct(comparison)}.`, evidenceKeys: ['discountRatePointChange', 'current.discountRate', 'comparison.discountRate'] }],
      reviewAfterDays: 14,
    },
    severity: points >= 0.1 ? 'HIGH' : 'MEDIUM',
    confidenceScore: Math.min(0.9, 0.68 + Math.min(evidence.current.orders, evidence.comparison.orders) / 1_000),
    impactScore: Math.max(current, points * 2),
    urgencyScore: 0.45 + points,
    window,
    evidence: {
      source: 'SHOPIFY_COMMERCE',
      current: evidence.current,
      comparison: evidence.comparison,
      discountRatePointChange: points,
      interpretation: 'Observed discount dependence; promotional intent is not inferred.',
    },
  });
}

export function returningCustomerDeteriorationRule(
  evidence: CommerceHealthEvidence,
  window: { currentStart: Date; currentEnd: Date; comparisonStart: Date; comparisonEnd: Date },
): RecommendationDraft | null {
  const currentCoverage = evidence.current.knownCustomerCoverage;
  const comparisonCoverage = evidence.comparison.knownCustomerCoverage;
  const current = evidence.current.returningOrderShare;
  const comparison = evidence.comparison.returningOrderShare;
  const points = pointChange(current, comparison);
  const currentKnown = evidence.current.newOrders + evidence.current.returningOrders;
  const comparisonKnown = evidence.comparison.newOrders + evidence.comparison.returningOrders;
  if (
    currentCoverage === null ||
    comparisonCoverage === null ||
    currentCoverage < 0.8 ||
    comparisonCoverage < 0.8 ||
    currentKnown < 20 ||
    comparisonKnown < 20 ||
    current === null ||
    comparison === null ||
    points === null ||
    points > -0.1
  ) {
    return null;
  }

  return storeRecommendation({
    ruleId: 'returning_customer_deterioration',
    title: 'Returning-customer order share weakened',
    summary: 'Returning orders make up a materially smaller share of classified Shopify orders than in the comparison period.',
    suggestedAction: `Send a win-back or replenishment offer to customers who last bought more than 30 days ago, and hold acquisition spend increases until it recovers: returning customers are ${pct(current)} of orders, down from ${pct(comparison)}.`,
    decision: {
      action: 'HOLD',
      moneyAtStake: unknownMoney('This is an order classification, not a cohort. What a returning customer is worth (their lifetime value) is not worked out here, so the amount at stake is unknown.'),
      because: [{ domain: 'CUSTOMERS', summary: `Returning customers are ${pct(current)} of classified orders, down from ${pct(comparison)}.`, evidenceKeys: ['returningSharePointChange', 'current.returningOrderShare', 'comparison.returningOrderShare'] }],
      reviewAfterDays: 14,
    },
    severity: points <= -0.2 ? 'HIGH' : 'MEDIUM',
    confidenceScore: Math.min(0.9, 0.72 + Math.min(currentKnown, comparisonKnown) / 1_000),
    impactScore: 0.45 + Math.min(0.35, Math.abs(points)),
    urgencyScore: 0.45 + Math.min(0.35, Math.abs(points)),
    window,
    evidence: {
      source: 'SHOPIFY_CUSTOMER_ORDER_CLASSIFICATION',
      current: evidence.current,
      comparison: evidence.comparison,
      returningSharePointChange: points,
      interpretation: 'Order classification only; this is not cohort retention or customer LTV.',
    },
  });
}

export function inventoryRunwayRiskRule(
  evidence: ProductEvidence,
  window: { start: Date; end: Date },
  planning: InventoryPlanningAssumptions = { restockLeadTimeDays: 7, lowStockThreshold: 0 },
): RecommendationDraft | null {
  if (
    !evidence.inventoryTrusted ||
    evidence.stockAvailable === null ||
    evidence.stockAvailable < 0 ||
    evidence.recentUnitsPerDay === null ||
    evidence.recentUnitsPerDay <= 0 ||
    // Few units only matter on a product that carries revenue; with an unknown share that cannot be said.
    (evidence.units < 3 && (evidence.revenueShare === null || evidence.revenueShare < 0.03)) ||
    evidence.mappedMetaSpend > 0
  ) {
    return null;
  }

  const leadTimeDemand = evidence.recentUnitsPerDay * Math.max(0, planning.restockLeadTimeDays);
  const reorderPoint = wholeUnits(leadTimeDemand + Math.max(0, planning.lowStockThreshold));
  if (evidence.stockAvailable > reorderPoint) return null;

  const shortfall = Math.max(0, reorderPoint - evidence.stockAvailable);
  const urgency = clamp01(0.55 + shortfall / Math.max(1, reorderPoint) * 0.45);
  const critical =
    evidence.stockAvailable <= Math.max(0, planning.lowStockThreshold) ||
    evidence.stockAvailable <= leadTimeDemand;

  return {
    ruleId: 'inventory_runway_risk',
    ruleVersion: RULE_VERSION,
    category: 'INVENTORY_RISK',
    severity: critical ? 'CRITICAL' : 'HIGH',
    entityType: 'PRODUCT',
    entityId: evidence.entityId,
    externalEntityId: evidence.externalEntityId,
    title: 'Observed stock runway is getting short',
    summary: 'Trusted Shopify inventory and recent observed unit velocity place current stock at or below the merchant-configured reorder point even without mapped paid-spend pressure.',
    suggestedAction: `Order at least ${Math.max(1, shortfall)} more units today: ${evidence.stockAvailable} in stock is at or below the reorder point of ${reorderPoint} (${evidence.recentUnitsPerDay.toFixed(1)} units a day × ${planning.restockLeadTimeDays}-day lead time${planning.lowStockThreshold > 0 ? ` + ${planning.lowStockThreshold} low-stock threshold` : ''}).`,
    impactScore: clamp01(Math.max(0.25, evidence.revenueShare ?? 0)),
    confidenceScore: 0.82,
    urgencyScore: urgency,
    evidenceQuality: 'HIGH',
    attributionPrecision: 'SHOPIFY_COMMERCE',
    limitations: [],
    observationStart: window.start,
    observationEnd: window.end,
    comparisonStart: null,
    comparisonEnd: null,
    evidence: {
      source: 'TRUSTED_SHOPIFY_INVENTORY_PLUS_OBSERVED_VELOCITY',
      stockAvailable: evidence.stockAvailable,
      recentUnitsPerDay: evidence.recentUnitsPerDay,
      daysCover: evidence.daysCover,
      revenueShare: evidence.revenueShare,
      restockLeadTimeDays: planning.restockLeadTimeDays,
      lowStockThreshold: planning.lowStockThreshold,
      leadTimeDemand,
      reorderPoint,
      inventoryInterpretation: 'CURRENT_VELOCITY_REORDER_POINT_NOT_FORECAST',
    },
  };
}

export function mappingCoverageDegradedRule(input: {
  mappingCoverage: number;
  totalMetaSpend: number;
  window: { start: Date; end: Date };
}): RecommendationDraft | null {
  if (input.totalMetaSpend <= 0 || input.mappingCoverage >= 0.6) return null;
  const severe = input.mappingCoverage < 0.3;
  return {
    ruleId: 'mapping_coverage_degraded',
    ruleVersion: RULE_VERSION,
    category: 'MAPPING_HEALTH',
    severity: severe ? 'HIGH' : 'MEDIUM',
    entityType: 'STORE',
    entityId: null,
    externalEntityId: null,
    title: 'A material share of Meta spend is not mapped to products',
    summary: 'Metrico cannot make complete product-level paid-demand comparisons while mapping coverage is low.',
    suggestedAction: `Confirm the product for your highest-spend unmapped ads: only ${Math.round(input.mappingCoverage * 100)}% of ${Math.round(input.totalMetaSpend).toLocaleString('en-US')} of Meta spend is mapped to a product, so product-level decisions cannot be made for the rest.`,
    decision: {
      action: 'FILL_COSTS',
      moneyAtStake: unknownMoney(`${Math.round((1 - input.mappingCoverage) * 100)}% of Meta spend cannot be judged against product margin until its ads are linked to products.`),
      because: [{ domain: 'ADS', summary: `Only ${Math.round(input.mappingCoverage * 100)}% of Meta spend is mapped to products.`, evidenceKeys: ['mappingCoverage', 'unmappedCoverage', 'totalMetaSpend'] }],
      blockedBy: [{ code: 'AD_MAPPING_LOW', message: 'Most Meta spend is not linked to a product.' }],
      reviewAfterDays: 7,
    },
    impactScore: clamp01(1 - input.mappingCoverage),
    confidenceScore: 0.95,
    urgencyScore: severe ? 0.8 : 0.6,
    evidenceQuality: 'HIGH',
    attributionPrecision: 'STORE',
    limitations: [],
    observationStart: input.window.start,
    observationEnd: input.window.end,
    comparisonStart: null,
    comparisonEnd: null,
    evidence: {
      source: 'STRIDE_MAPPING_COVERAGE',
      mappingCoverage: input.mappingCoverage,
      unmappedCoverage: 1 - input.mappingCoverage,
      totalMetaSpend: input.totalMetaSpend,
    },
  };
}
