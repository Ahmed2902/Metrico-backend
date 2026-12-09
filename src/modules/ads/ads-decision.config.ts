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
  /** No decision within this many days of an edit to the campaign (a budget or bid change restarts learning). */
  minDaysSinceEdit: 3,
  /** A campaign must hold at least this share of ad spend before a "fill in your costs" prompt is raised for it. */
  materialSpendShare: 0.1,
  /** When the merchant should look again at a decision. */
  reviewAfterDays: 7,
} as const;

export type AdsDecisionConfig = typeof ADS_DECISION_CONFIG;
