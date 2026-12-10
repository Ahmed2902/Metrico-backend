/**
 * Guard rails and thresholds for the ad decision rules (AHM-251). One place, so they can be tuned without touching a rule.
 * Agreed with the merchant on 2026-12-09; the reasons are in the project 12 description.
 */
export const ADS_DECISION_CONFIG = {
  /** Length of one comparison week. A CUT needs two full weeks of spend, so a campaign is at least 8 days old before it is judged. */
  windowDays: 7,
  /** Below this many impressions in the week there is too little delivery to judge. */
  minImpressions: 1_000,
  /** The week's spend must be at least this many times the break-even cost per order, so a decision rests on enough purchases-worth of spend. */
  spendMultipleOfBreakEvenCpa: 2,
  /** ROAS at least this far under break-even, in both weeks, counts as losing money. */
  belowBreakEvenTolerance: 0.1,
  /** ROAS at least this far over break-even, in both weeks, counts as headroom. */
  headroomThreshold: 0.25,
  /** The largest share of a budget a CUT suggests removing (a campaign that never breaks even is paused instead). */
  maxCutShare: 0.5,
  /** The smallest cut worth suggesting. */
  minCutShare: 0.1,
  /** The largest budget raise a SCALE suggests. */
  maxRaiseShare: 0.2,
  /** Credited orders needed in the week before a SCALE. */
  minCreditedOrdersForScale: 10,
  /** The latest week may not be worse than this share of the earlier one for a SCALE. */
  stableRoasFloor: 0.9,
  /** Provider ROAS this far from Metrico's order-value ROAS lowers confidence. */
  providerGapLowersConfidence: 0.3,
  /** This share of the credited orders brought back by the courier is worth saying in the decision (AHM-266). */
  returnedOrdersMaterialShare: 0.1,
  /** This share of the counted orders still with the courier lowers confidence: their outcome is not final (AHM-266). */
  stillMovingLowersConfidence: 0.2,
  /** No decision within this many days of an edit to the campaign (a budget or bid change restarts learning). */
  minDaysSinceEdit: 3,
  /** A campaign must hold at least this share of ad spend before a "fill in your costs" prompt is raised for it. */
  materialSpendShare: 0.1,
  /** When the merchant should look again at a decision. */
  reviewAfterDays: 7,
  /** When to stop trusting the numbers behind an ad decision (AHM-255). */
  trust: {
    /** Days of event delivery read. The same week the delivery findings use. */
    deliveryDays: 7,
    /** Fewer orders than this and delivery health says nothing about a platform. */
    minOrders: 20,
    /** The platform acknowledged less than this share of the orders Metrico meant to send: fix delivery before changing budgets. */
    untrustedBelowSeenShare: 0.5,
    /** Below this share, decisions are kept with lower confidence. */
    degradedBelowSeenShare: 0.8,
    /** Failed purchase events at or above this share of finished ones lower confidence (needs 20 finished). */
    degradedFailureRate: 0.1,
    /** Acknowledged purchases that arrived more than 24 hours late, at or above this share, lower confidence (needs 10 acknowledged). */
    degradedLateShare: 0.2,
    /** A pixel that saw no event for this long lowers confidence. */
    pixelStaleHours: 48,
    /** Confidence is multiplied by this when tracking is degraded. */
    degradedConfidenceFactor: 0.75,
  },
} as const;

export type AdsDecisionConfig = typeof ADS_DECISION_CONFIG;
