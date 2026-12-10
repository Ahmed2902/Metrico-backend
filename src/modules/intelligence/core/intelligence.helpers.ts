import { REQUIRED_COST_COVERAGE } from '../../analytics-core/index.js';
import type { CommerceHealthEvidence, RecommendationDraft, RecommendationLimitation } from '../intelligence.types.js';


export const DECISION_WINDOW_DAYS = 7;
export const PRODUCT_WINDOW_DAYS = 28;
export const STALE_SYNC_HOURS = 48;
export const MIN_MAPPING_COVERAGE = 0.6;
/** Same rule as product contribution: a profit needs every cost (see analytics-core product-contribution). */
export const MIN_COST_COVERAGE = REQUIRED_COST_COVERAGE;

export function ageHours(value: Date | null | undefined, now: Date): number | null {
  if (!value) return null;
  return Math.max(0, (now.getTime() - value.getTime()) / 3_600_000);
}

export function priority(recommendation: RecommendationDraft): number {
  return recommendation.impactScore * recommendation.confidenceScore * recommendation.urgencyScore;
}

export function evidenceQuality(confidenceScore: number, limitations: RecommendationLimitation[]) {
  const severe = limitations.some((limitation) =>
    [
      'MAPPING_COVERAGE_VERY_LOW',
      'META_ACCOUNTS_NOT_SELECTED',
      'META_CONNECTION_BLOCKED',
      'META_INSIGHTS_MISSING',
      'META_SYNC_STALE',
      'SHOPIFY_CONNECTION_BLOCKED',
      'PIXEL_BEHAVIOR_MISSING',
      'PIXEL_ROLLUP_ERROR',
    ].includes(limitation.code),
  );
  if (!severe && confidenceScore >= 0.82) return 'HIGH' as const;
  if (confidenceScore >= 0.58) return 'MEDIUM' as const;
  return 'LOW' as const;
}

export function bucketDate(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

export function emptyCommerceHealth(): CommerceHealthEvidence {
  const metrics = () => ({
    orders: 0,
    orderValue: 0,
    refunds: 0,
    discounts: 0,
    refundRate: null,
    discountRate: null,
    newOrders: 0,
    returningOrders: 0,
    unknownCustomerOrders: 0,
    knownCustomerCoverage: null,
    returningOrderShare: null,
  });
  return { current: metrics(), comparison: metrics() };
}
