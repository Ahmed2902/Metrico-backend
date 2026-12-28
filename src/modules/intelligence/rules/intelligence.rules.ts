import { wholeUnits } from '../../../lib/suggested-units.js';
import { costCoverageIsComplete } from '../../analytics-core/index.js';
import { unknownMoney } from '../findings/decision.js';
import type {
  CampaignEvidence,
  CreativeEvidence,
  HistoricalMetrics,
  ProductEvidence,
  RecommendationAttributionPrecision,
  RecommendationDraft,
  RecommendationLimitation,
  SharedExposureEvidence,
} from '../intelligence.types.js';

const RULE_VERSION = '2';
const MIN_PERIOD_IMPRESSIONS = 1_000;
const MIN_PRODUCT_MAPPING_CONFIDENCE = 0.7;
const LOW_GLOBAL_MAPPING_COVERAGE = 0.6;

type InventoryPlanningAssumptions = {
  restockLeadTimeDays: number;
  lowStockThreshold: number;
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function change(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous === 0) return null;
  return (current - previous) / Math.abs(previous);
}

function round(value: number | null, digits = 4): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function priorityParts(impact: number, confidence: number, urgency: number) {
  return {
    impactScore: clamp01(impact),
    confidenceScore: clamp01(confidence),
    urgencyScore: clamp01(urgency),
  };
}

function inventoryReorderState(
  input: { stockAvailable: number | null; recentUnitsPerDay: number | null },
  planning: InventoryPlanningAssumptions,
) {
  if (
    input.stockAvailable === null ||
    input.stockAvailable < 0 ||
    input.recentUnitsPerDay === null ||
    input.recentUnitsPerDay <= 0
  ) {
    return null;
  }
  const leadTimeDays = Math.max(0, planning.restockLeadTimeDays);
  const lowStockThreshold = Math.max(0, planning.lowStockThreshold);
  const leadTimeDemand = input.recentUnitsPerDay * leadTimeDays;
  const reorderPoint = wholeUnits(leadTimeDemand + lowStockThreshold);
  const criticalDays = Math.max(1, leadTimeDays / 2);
  const criticalDemand = input.recentUnitsPerDay * criticalDays;
  const shortfall = Math.max(0, reorderPoint - input.stockAvailable);
  return {
    leadTimeDemand,
    reorderPoint,
    atRisk: input.stockAvailable <= reorderPoint,
    critical:
      input.stockAvailable <= lowStockThreshold ||
      input.stockAvailable <= criticalDemand,
    urgency: clamp01(0.55 + shortfall / Math.max(1, reorderPoint) * 0.45),
  };
}

function recommendationContext(input: {
  baseConfidence: number;
  attributionPrecision: RecommendationAttributionPrecision;
  limitations?: RecommendationLimitation[];
}) {
  const limitations = input.limitations ?? [];
  const severe = limitations.some((limitation) =>
    ['TARGET_UNRESOLVED', 'TARGET_UNKNOWN', 'MAPPING_COVERAGE_VERY_LOW'].includes(limitation.code),
  );
  const warningPenalty = limitations.length === 0 ? 1 : severe ? 0.75 : 0.88;
  const confidenceScore = clamp01(input.baseConfidence * warningPenalty);
  const evidenceQuality =
    !severe && confidenceScore >= 0.82
      ? ('HIGH' as const)
      : confidenceScore >= 0.58
        ? ('MEDIUM' as const)
        : ('LOW' as const);

  return {
    confidenceScore,
    evidenceQuality,
    attributionPrecision: input.attributionPrecision,
    limitations,
  };
}

function productLimitations(evidence: ProductEvidence): RecommendationLimitation[] {
  if (evidence.mappingCoverage >= LOW_GLOBAL_MAPPING_COVERAGE) return [];
  const veryLow = evidence.mappingCoverage < 0.3;
  return [
    {
      code: veryLow ? 'MAPPING_COVERAGE_VERY_LOW' : 'MAPPING_COVERAGE_PARTIAL',
      message: veryLow
        ? 'Less than 30% of same-currency Meta spend is exactly mapped. This recommendation uses the product evidence that is mapped, but account-wide comparisons are materially incomplete.'
        : 'Less than 60% of same-currency Meta spend is exactly mapped. This recommendation uses the product evidence that is mapped, but account-wide comparisons are incomplete.',
    },
  ];
}

function productCoverageConfidenceFactor(mappingCoverage: number): number {
  if (mappingCoverage >= LOW_GLOBAL_MAPPING_COVERAGE) return 1;
  return 0.7 + 0.3 * clamp01(mappingCoverage / LOW_GLOBAL_MAPPING_COVERAGE);
}

function windowFields(evidence: CampaignEvidence | CreativeEvidence) {
  const days = Math.max(
    1,
    Math.round((evidence.end.getTime() - evidence.start.getTime()) / 86_400_000) + 1,
  );
  return {
    observationStart: evidence.start,
    observationEnd: evidence.end,
    comparisonStart: new Date(evidence.start.getTime() - days * 86_400_000),
    comparisonEnd: new Date(evidence.start.getTime() - 86_400_000),
  };
}

export function campaignEfficiencyRule(evidence: CampaignEvidence): RecommendationDraft | null {
  if (
    evidence.current.impressions < MIN_PERIOD_IMPRESSIONS ||
    evidence.comparison.impressions < MIN_PERIOD_IMPRESSIONS ||
    evidence.current.spend <= 0 ||
    evidence.comparison.spend <= 0
  ) {
    return null;
  }

  const spendChange = change(evidence.current.spend, evidence.comparison.spend);
  const roasChange = change(evidence.current.roas, evidence.comparison.roas);
  const cpaChange = change(evidence.current.cpa, evidence.comparison.cpa);
  const ctrChange = change(evidence.current.ctr, evidence.comparison.ctr);
  const cpmChange = change(evidence.current.cpm, evidence.comparison.cpm);

  const roasWeak = roasChange !== null && roasChange <= -0.2;
  const cpaWeak = cpaChange !== null && cpaChange >= 0.2;
  const spendExpanded = spendChange !== null && spendChange >= 0.15;
  if (!spendExpanded || (!roasWeak && !cpaWeak)) return null;

  const driverSignals = [
    ctrChange !== null && ctrChange <= -0.15,
    cpmChange !== null && cpmChange >= 0.15,
    cpaWeak,
  ].filter(Boolean).length;
  const magnitude = Math.max(Math.abs(roasChange ?? 0), Math.max(cpaChange ?? 0, 0));
  const severity = magnitude >= 0.35 ? 'HIGH' : 'MEDIUM';
  const support = clamp01(
    Math.min(evidence.current.impressions, evidence.comparison.impressions) / 10_000,
  );
  const parts = priorityParts(
    Math.max(evidence.spendShare, 0.15),
    0.55 + support * 0.25 + Math.min(driverSignals, 2) * 0.1,
    0.5 + clamp01(magnitude) * 0.5,
  );
  const context = recommendationContext({
    baseConfidence: parts.confidenceScore,
    attributionPrecision: 'META_PROVIDER',
  });

  return {
    ruleId: 'campaign_efficiency_deterioration',
    ruleVersion: RULE_VERSION,
    category: 'CAMPAIGN_EFFICIENCY',
    severity,
    entityType: 'CAMPAIGN',
    entityId: evidence.entityId,
    externalEntityId: evidence.externalEntityId,
    title: 'Campaign efficiency weakened while spend increased',
    summary:
      'Observed spend increased versus the comparison period while provider-reported efficiency weakened.',
    suggestedAction: `Hold this campaign's budget where it is: spend rose ${Math.round((spendChange ?? 0) * 100)}% while ${roasWeak ? `ROAS moved ${Math.round((roasChange ?? 0) * 100)}%` : `cost per purchase rose ${Math.round((cpaChange ?? 0) * 100)}%`}. If the next 7 days do not recover, cut the budget back to the earlier level.`,
    impactScore: parts.impactScore,
    urgencyScore: parts.urgencyScore,
    ...context,
    ...windowFields(evidence),
    evidence: {
      source: 'META_PROVIDER_ATTRIBUTION',
      currency: evidence.currency,
      spendShare: round(evidence.spendShare),
      current: evidence.current,
      comparison: evidence.comparison,
      changes: {
        spend: round(spendChange),
        roas: round(roasChange),
        cpa: round(cpaChange),
        ctr: round(ctrChange),
        cpm: round(cpmChange),
      },
    },
  };
}

/**
 * Creative fatigue thresholds (AHM-190). A creative shows fatigue symptoms only when all three legs hold against
 * the comparison period: repeat exposure up, click-through down, and efficiency down. It needs enough impressions
 * and enough spend in both periods, so a creative that barely ran is never flagged. A provider that does not report
 * frequency has an Unknown frequency, so the rule does not run for it; a missing value is never read as 0.
 */
export const CREATIVE_FATIGUE_THRESHOLDS = {
  /** Impressions needed in each period. */
  minImpressions: 2_000,
  /** The creative's share of the account's paid spend needed in the current period. */
  minSpendShare: 0.02,
  /** Frequency rose by at least this much (a fraction of the earlier value). */
  frequencyRise: 0.2,
  /** Click-through fell by at least this much. */
  ctrFall: 0.2,
  /** Cost per purchase rose by at least this much, or ROAS fell by at least roasFall. */
  cpaRise: 0.15,
  roasFall: 0.2,
} as const;

export type CreativeFatigueState = 'SIGNALS' | 'NONE' | 'UNKNOWN';
export type CreativeFatigueUnknownReason = 'NOT_ENOUGH_IMPRESSIONS' | 'LOW_SPEND' | 'NO_FREQUENCY';

export interface CreativeFatigueSignals {
  state: CreativeFatigueState;
  /** Why the state is UNKNOWN. Null otherwise. */
  reason: CreativeFatigueUnknownReason | null;
  changes: { frequency: number | null; ctr: number | null; cpa: number | null; roas: number | null };
  /** The largest of the changes that mattered. Only meaningful when state is SIGNALS. */
  magnitude: number;
}

/** The pure fatigue check, shared by the finding rule and the top-creatives read so they cannot disagree. */
export function creativeFatigueSignals(
  current: Pick<HistoricalMetrics, 'impressions' | 'spend' | 'frequency' | 'ctr' | 'cpa' | 'roas'>,
  comparison: Pick<HistoricalMetrics, 'impressions' | 'spend' | 'frequency' | 'ctr' | 'cpa' | 'roas'>,
  spendShare: number,
): CreativeFatigueSignals {
  const none = { frequency: null, ctr: null, cpa: null, roas: null };
  const T = CREATIVE_FATIGUE_THRESHOLDS;
  if (current.impressions < T.minImpressions || comparison.impressions < T.minImpressions) return { state: 'UNKNOWN', reason: 'NOT_ENOUGH_IMPRESSIONS', changes: none, magnitude: 0 };
  if (current.spend <= 0 || comparison.spend <= 0 || spendShare < T.minSpendShare) return { state: 'UNKNOWN', reason: 'LOW_SPEND', changes: none, magnitude: 0 };
  if (current.frequency === null || comparison.frequency === null) return { state: 'UNKNOWN', reason: 'NO_FREQUENCY', changes: none, magnitude: 0 };

  const frequencyChange = change(current.frequency, comparison.frequency);
  const ctrChange = change(current.ctr, comparison.ctr);
  const cpaChange = change(current.cpa, comparison.cpa);
  const roasChange = change(current.roas, comparison.roas);
  const repeatExposureUp = frequencyChange !== null && frequencyChange >= T.frequencyRise;
  const engagementDown = ctrChange !== null && ctrChange <= -T.ctrFall;
  const efficiencyDown = (cpaChange !== null && cpaChange >= T.cpaRise) || (roasChange !== null && roasChange <= -T.roasFall);
  const magnitude = Math.max(frequencyChange ?? 0, Math.abs(ctrChange ?? 0), cpaChange ?? Math.abs(roasChange ?? 0));
  return {
    state: repeatExposureUp && engagementDown && efficiencyDown ? 'SIGNALS' : 'NONE',
    reason: null,
    changes: { frequency: frequencyChange, ctr: ctrChange, cpa: cpaChange, roas: roasChange },
    magnitude,
  };
}

export function creativeFatigueRule(evidence: CreativeEvidence): RecommendationDraft | null {
  const signals = creativeFatigueSignals(evidence.current, evidence.comparison, evidence.spendShare);
  if (signals.state !== 'SIGNALS') return null;
  const magnitude = signals.magnitude;
  const support = clamp01(
    Math.min(evidence.current.impressions, evidence.comparison.impressions) / 15_000,
  );
  const parts = priorityParts(
    Math.max(evidence.spendShare, 0.1),
    0.65 + support * 0.25,
    0.55 + clamp01(magnitude) * 0.45,
  );
  const context = recommendationContext({
    baseConfidence: parts.confidenceScore,
    attributionPrecision: 'META_PROVIDER',
  });

  return {
    ruleId: 'creative_fatigue_symptoms',
    ruleVersion: RULE_VERSION,
    category: 'CREATIVE_FATIGUE',
    severity: magnitude >= 0.4 ? 'HIGH' : 'MEDIUM',
    entityType: 'CREATIVE',
    entityId: evidence.entityId,
    externalEntityId: evidence.externalEntityId,
    title: 'Creative shows historical fatigue symptoms',
    summary:
      'Repeat exposure increased while click-through and conversion efficiency weakened versus the comparison period.',
    suggestedAction: `Replace this creative with a new one and keep the old one running beside it for a week: click-through moved ${Math.round((signals.changes.ctr ?? 0) * 100)}% and cost per purchase moved ${Math.round((signals.changes.cpa ?? 0) * 100)}%.`,
    impactScore: parts.impactScore,
    urgencyScore: parts.urgencyScore,
    ...context,
    ...windowFields(evidence),
    // One card per creative with the creative rules (AHM-263): the rule keeps its key and gains a decision on the same target.
    decision: {
      action: 'FIX_CREATIVE',
      change: null,
      moneyAtStake: unknownMoney('How much a replacement creative would earn cannot be worked out before it runs. The amount at risk is this creative’s spend.'),
      because: [{ domain: 'CREATIVE', summary: 'Repeat exposure rose while click-through and efficiency fell against the comparison period.', evidenceKeys: ['changes.frequency', 'changes.ctr', 'changes.cpa'] }],
      blockedBy: [],
      reviewAfterDays: 7,
    },
    evidence: {
      source: 'META_PROVIDER_ATTRIBUTION',
      currency: evidence.currency,
      spendShare: round(evidence.spendShare),
      current: evidence.current,
      comparison: evidence.comparison,
      changes: {
        frequency: round(signals.changes.frequency),
        ctr: round(signals.changes.ctr),
        cpa: round(signals.changes.cpa),
        roas: round(signals.changes.roas),
      },
      interpretation: 'OBSERVATIONAL_SYMPTOMS_NOT_PREDICTION',
    },
  };
}

export function underexposedProductRule(
  evidence: ProductEvidence,
  window: { start: Date; end: Date },
): RecommendationDraft | null {
  if (
    evidence.units < 5 ||
    evidence.mappingConfidence < MIN_PRODUCT_MAPPING_CONFIDENCE ||
    evidence.revenueShare === null ||
    evidence.revenueShare < 0.08 ||
    evidence.mappedSpendShare >= evidence.revenueShare * 0.6
  ) {
    return null;
  }

  const limitations = productLimitations(evidence);
  const relativeGap = evidence.revenueShare - evidence.mappedSpendShare;
  const parts = priorityParts(
    Math.max(evidence.revenueShare, 0.1),
    (0.55 + evidence.mappingConfidence * 0.25 + Math.min(evidence.mappingCoverage, 1) * 0.2) *
      productCoverageConfidenceFactor(evidence.mappingCoverage),
    clamp01(relativeGap * 3),
  );
  const context = recommendationContext({
    baseConfidence: parts.confidenceScore,
    attributionPrecision: 'EXACT_PRODUCT',
    limitations,
  });

  return {
    ruleId: 'underexposed_commerce_winner',
    ruleVersion: RULE_VERSION,
    category: 'UNDEREXPOSED_PRODUCT',
    severity: relativeGap >= 0.2 ? 'HIGH' : 'MEDIUM',
    entityType: 'PRODUCT',
    entityId: evidence.entityId,
    externalEntityId: evidence.externalEntityId,
    title: 'Strong commerce contribution with relatively low mapped paid exposure',
    summary:
      'This product represents a larger share of Shopify revenue than its share of high-confidence mapped Meta spend.',
    suggestedAction: `Run a small paid test for this product for 7 days before raising any budget: it is ${Math.round(evidence.revenueShare * 100)}% of your revenue but only ${Math.round(evidence.mappedSpendShare * 100)}% of mapped ad spend.`,
    impactScore: parts.impactScore,
    urgencyScore: parts.urgencyScore,
    ...context,
    observationStart: window.start,
    observationEnd: window.end,
    comparisonStart: null,
    comparisonEnd: null,
    evidence: {
      source: 'SHOPIFY_PLUS_MAPPED_META',
      revenue: round(evidence.netRevenue, 2),
      units: evidence.units,
      revenueShare: round(evidence.revenueShare),
      mappedMetaSpend: round(evidence.mappedMetaSpend, 2),
      mappedSpendShare: round(evidence.mappedSpendShare),
      mappingConfidence: round(evidence.mappingConfidence),
      mappingCoverage: round(evidence.mappingCoverage),
    },
  };
}

export function paidCommerceMismatchRule(
  evidence: ProductEvidence,
  window: { start: Date; end: Date },
): RecommendationDraft | null {
  const hasCommerceSupport = evidence.units >= 2;
  const hasPaidSupport = evidence.mappedImpressions >= MIN_PERIOD_IMPRESSIONS;
  if (
    (!hasCommerceSupport && !hasPaidSupport) ||
    evidence.mappingConfidence < MIN_PRODUCT_MAPPING_CONFIDENCE ||
    evidence.mappedSpendShare < 0.08 ||
    evidence.revenueShare === null ||
    evidence.revenueShare > evidence.mappedSpendShare * 0.55
  ) {
    return null;
  }

  const limitations = productLimitations(evidence);
  const gap = evidence.mappedSpendShare - evidence.revenueShare;
  const impressionSupport = clamp01(evidence.mappedImpressions / 10_000);
  const parts = priorityParts(
    Math.max(evidence.mappedSpendShare, 0.1),
    (0.5 + evidence.mappingConfidence * 0.2 + Math.min(evidence.mappingCoverage, 1) * 0.2 + impressionSupport * 0.1) *
      productCoverageConfidenceFactor(evidence.mappingCoverage),
    clamp01(gap * 3),
  );
  const context = recommendationContext({
    baseConfidence: parts.confidenceScore,
    attributionPrecision: 'EXACT_PRODUCT',
    limitations,
  });

  return {
    ruleId: 'paid_commerce_exposure_mismatch',
    ruleVersion: RULE_VERSION,
    category: 'PAID_COMMERCE_MISMATCH',
    severity: gap >= 0.2 ? 'HIGH' : 'MEDIUM',
    entityType: 'PRODUCT',
    entityId: evidence.entityId,
    externalEntityId: evidence.externalEntityId,
    title: 'Paid exposure is high relative to observed commerce contribution',
    summary:
      'High-confidence mapped Meta spend represents a materially larger share than this product contributes to Shopify revenue.',
    suggestedAction: `Do not add budget to the ads for this product: they take ${Math.round(evidence.mappedSpendShare * 100)}% of mapped spend for ${Math.round(evidence.revenueShare * 100)}% of revenue. Move budget to products that earn their share, or fix this product's landing page first.`,
    impactScore: parts.impactScore,
    urgencyScore: parts.urgencyScore,
    ...context,
    observationStart: window.start,
    observationEnd: window.end,
    comparisonStart: null,
    comparisonEnd: null,
    evidence: {
      source: 'SHOPIFY_PLUS_MAPPED_META',
      revenue: round(evidence.netRevenue, 2),
      units: evidence.units,
      revenueShare: round(evidence.revenueShare),
      mappedMetaSpend: round(evidence.mappedMetaSpend, 2),
      mappedImpressions: evidence.mappedImpressions,
      mappedSpendShare: round(evidence.mappedSpendShare),
      mappingConfidence: round(evidence.mappingConfidence),
      mappingCoverage: round(evidence.mappingCoverage),
    },
  };
}

export function marginTrapRule(
  evidence: ProductEvidence,
  window: { start: Date; end: Date },
): RecommendationDraft | null {
  if (
    !costCoverageIsComplete(evidence.costCoverage) ||
    evidence.providerRoas === null ||
    evidence.providerRoas < 1.5 ||
    evidence.contributionAfterAds === null ||
    evidence.contributionAfterAds > 0
  ) {
    return null;
  }

  const limitations = productLimitations(evidence);
  const parts = priorityParts(
    Math.max(evidence.mappedSpendShare, evidence.revenueShare ?? 0),
    (0.65 + evidence.costCoverage * 0.25 + evidence.mappingConfidence * 0.1) *
      productCoverageConfidenceFactor(evidence.mappingCoverage),
    0.8,
  );
  const context = recommendationContext({
    baseConfidence: parts.confidenceScore,
    attributionPrecision: 'EXACT_PRODUCT',
    limitations,
  });

  return {
    ruleId: 'provider_roas_margin_trap',
    ruleVersion: RULE_VERSION,
    category: 'MARGIN_TRAP',
    severity: 'HIGH',
    entityType: 'PRODUCT',
    entityId: evidence.entityId,
    externalEntityId: evidence.externalEntityId,
    title: 'Strong provider ROAS does not translate into contribution after ads',
    summary:
      'Meta-attributed return looks positive, but observed product cost and mapped ad spend leave contribution after ads at or below zero.',
    suggestedAction: `Do not scale this product's ads on provider ROAS${evidence.providerRoas !== null ? ` of ${round(evidence.providerRoas)}` : ''}: after product cost and mapped ad spend it leaves ${round(evidence.contributionAfterAds, 2)} ${evidence.currency}. Raise the price or cut its spend.`,
    impactScore: parts.impactScore,
    urgencyScore: parts.urgencyScore,
    ...context,
    observationStart: window.start,
    observationEnd: window.end,
    comparisonStart: null,
    comparisonEnd: null,
    evidence: {
      source: 'SHOPIFY_ECONOMICS_PLUS_MAPPED_META',
      providerRoas: round(evidence.providerRoas),
      contributionBeforeAds: round(evidence.contributionBeforeAds, 2),
      contributionAfterAds: round(evidence.contributionAfterAds, 2),
      mappedMetaSpend: round(evidence.mappedMetaSpend, 2),
      costCoverage: round(evidence.costCoverage),
      mappingConfidence: round(evidence.mappingConfidence),
      mappingCoverage: round(evidence.mappingCoverage),
    },
  };
}

export function inventorySpendConflictRule(
  evidence: ProductEvidence,
  window: { start: Date; end: Date },
  planning: InventoryPlanningAssumptions = { restockLeadTimeDays: 10, lowStockThreshold: 0 },
): RecommendationDraft | null {
  if (!evidence.inventoryTrusted || evidence.mappedMetaSpend <= 0) return null;
  const state = inventoryReorderState(evidence, planning);
  if (!state?.atRisk) return null;

  const limitations = productLimitations(evidence);
  const parts = priorityParts(
    Math.max(evidence.revenueShare ?? 0, evidence.mappedSpendShare),
    0.8 * productCoverageConfidenceFactor(evidence.mappingCoverage),
    state.urgency,
  );
  const context = recommendationContext({
    baseConfidence: parts.confidenceScore,
    attributionPrecision: 'EXACT_PRODUCT',
    limitations,
  });

  return {
    ruleId: 'inventory_spend_conflict',
    ruleVersion: RULE_VERSION,
    category: 'INVENTORY_SPEND_CONFLICT',
    severity: state.critical ? 'CRITICAL' : 'HIGH',
    entityType: 'PRODUCT',
    entityId: evidence.entityId,
    externalEntityId: evidence.externalEntityId,
    title: 'Paid exposure is supporting a product at its reorder point',
    summary:
      'Trusted Shopify inventory and recent observed unit velocity place current stock at or below the merchant-configured reorder point while mapped Meta spend remains active.',
    suggestedAction: `Order stock today and keep this product's ad budget flat until it arrives: ${evidence.stockAvailable ?? 'little'} units are left${evidence.recentUnitsPerDay ? ` at ${round(evidence.recentUnitsPerDay)} a day` : ''}, at or below the reorder point.`,
    impactScore: parts.impactScore,
    urgencyScore: parts.urgencyScore,
    ...context,
    observationStart: window.start,
    observationEnd: window.end,
    comparisonStart: null,
    comparisonEnd: null,
    evidence: {
      source: 'TRUSTED_SHOPIFY_INVENTORY_PLUS_MAPPED_META',
      stockAvailable: evidence.stockAvailable,
      recentUnitsPerDay: round(evidence.recentUnitsPerDay, 2),
      daysCover: round(evidence.daysCover, 2),
      mappedMetaSpend: round(evidence.mappedMetaSpend, 2),
      mappingCoverage: round(evidence.mappingCoverage),
      restockLeadTimeDays: planning.restockLeadTimeDays,
      lowStockThreshold: planning.lowStockThreshold,
      leadTimeDemand: round(state.leadTimeDemand, 2),
      reorderPoint: state.reorderPoint,
      inventoryInterpretation: 'CURRENT_VELOCITY_REORDER_POINT_NOT_FORECAST',
    },
  };
}

export function sharedExposureInventoryRule(
  evidence: SharedExposureEvidence,
  window: { start: Date; end: Date },
  planning: InventoryPlanningAssumptions = { restockLeadTimeDays: 10, lowStockThreshold: 0 },
): RecommendationDraft | null {
  if (
    !evidence.inventoryTrusted ||
    evidence.sharedAdSpend <= 0 ||
    evidence.impressions < MIN_PERIOD_IMPRESSIONS ||
    (!evidence.merchantConfirmed && evidence.scopeConfidence < MIN_PRODUCT_MAPPING_CONFIDENCE)
  ) {
    return null;
  }

  const affected = evidence.products
    .map((product) => ({ product, state: inventoryReorderState(product, planning) }))
    .filter(
      (entry): entry is {
        product: SharedExposureEvidence['products'][number];
        state: NonNullable<ReturnType<typeof inventoryReorderState>>;
      } => Boolean(entry.state?.atRisk),
    )
    .sort((left, right) => left.state.reorderPoint - right.state.reorderPoint);
  if (affected.length === 0) return null;

  const mostUrgent = affected.reduce((best, entry) =>
    entry.state.urgency > best.state.urgency ? entry : best,
  );
  const minimumDaysCover = Math.min(
    ...affected.map((entry) => entry.product.daysCover ?? Number.POSITIVE_INFINITY),
  );
  const limitations: RecommendationLimitation[] = [
    {
      code: 'SHARED_SPEND_NOT_ALLOCATED',
      message:
        'Meta spend is known at the ad level and is not divided between the promoted products without provider-level allocation evidence.',
    },
  ];
  if (evidence.scope === 'COLLECTION') {
    limitations.push({
      code: 'CURRENT_COLLECTION_MEMBERSHIP',
      message:
        'Affected products are based on the collection membership currently stored from Shopify, not reconstructed historical membership.',
    });
    if (evidence.collectionMembershipTruncated) {
      limitations.push({
        code: 'COLLECTION_MEMBERSHIP_TRUNCATED',
        message:
          'This recommendation evaluated a bounded sample of current collection members. Additional collection products were not expanded in this snapshot.',
      });
    }
  }

  const urgency = mostUrgent.state.urgency;
  const support = clamp01(evidence.impressions / 15_000);
  const baseConfidence =
    (evidence.merchantConfirmed ? 0.82 : 0.62 + evidence.scopeConfidence * 0.18) + support * 0.08;
  const context = recommendationContext({
    baseConfidence,
    attributionPrecision:
      evidence.scope === 'COLLECTION' ? 'COLLECTION' : 'SHARED_MULTI_PRODUCT',
    limitations,
  });

  return {
    ruleId: 'shared_exposure_inventory_conflict',
    ruleVersion: RULE_VERSION,
    category: 'INVENTORY_SPEND_CONFLICT',
    severity: affected.some((entry) => entry.state.critical) ? 'CRITICAL' : 'HIGH',
    entityType: 'AD',
    entityId: evidence.entityId,
    externalEntityId: evidence.externalEntityId,
    title:
      evidence.scope === 'COLLECTION'
        ? 'Collection ad includes products at their reorder point'
        : 'Multi-product ad includes products at their reorder point',
    summary:
      'Trusted Shopify inventory shows one or more promoted products at or below the merchant-configured reorder point while Meta spend remains active.',
    suggestedAction: `Order stock for the ${affected.length} affected product${affected.length === 1 ? '' : 's'} and keep this ad's budget flat until it arrives. Do not infer spend per product from the shared ad total.`,
    impactScore: clamp01(Math.max(0.2, evidence.sharedAdSpend > 0 ? 0.55 : 0)),
    urgencyScore: urgency,
    ...context,
    observationStart: window.start,
    observationEnd: window.end,
    comparisonStart: null,
    comparisonEnd: null,
    evidence: {
      source: 'TRUSTED_SHOPIFY_INVENTORY_PLUS_SHARED_META_EXPOSURE',
      scope: evidence.scope,
      currency: evidence.currency,
      sharedAdSpend: round(evidence.sharedAdSpend, 2),
      impressions: evidence.impressions,
      scopeConfidence: round(evidence.scopeConfidence),
      merchantConfirmed: evidence.merchantConfirmed,
      collectionMembershipTruncated: evidence.collectionMembershipTruncated,
      restockLeadTimeDays: planning.restockLeadTimeDays,
      lowStockThreshold: planning.lowStockThreshold,
      minimumDaysCover: Number.isFinite(minimumDaysCover) ? round(minimumDaysCover, 2) : null,
      affectedProducts: affected.map(({ product, state }) => ({
        entityId: product.entityId,
        externalEntityId: product.externalEntityId,
        name: product.name,
        stockAvailable: product.stockAvailable,
        recentUnitsPerDay: round(product.recentUnitsPerDay, 2),
        daysCover: round(product.daysCover, 2),
        leadTimeDemand: round(state.leadTimeDemand, 2),
        reorderPoint: state.reorderPoint,
      })),
      collections: evidence.collections,
      inventoryInterpretation: 'CURRENT_VELOCITY_REORDER_POINT_NOT_FORECAST',
      spendInterpretation: 'AD_LEVEL_SHARED_EXPOSURE_NOT_PRODUCT_LEVEL_ATTRIBUTION',
    },
  };
}