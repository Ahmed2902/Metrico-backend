/**
 * The decision block on a finding (AHM-250, project 12). Advice only: there is deliberately no field for an action
 * on an external platform. A decision says what to do, to which named entity, by how much, and what it is worth.
 *
 * This file imports nothing from the rest of intelligence so both the draft type and the finding type can use it.
 */

export const FINDING_DECISION_ACTIONS = ['CUT', 'SCALE', 'HOLD', 'RESTOCK', 'FIX_CREATIVE', 'FIX_LANDING', 'FIX_CHECKOUT', 'FILL_COSTS', 'FIX_TRACKING'] as const;
export type FindingDecisionAction = (typeof FINDING_DECISION_ACTIONS)[number];

/** Which part of the business contributed to a decision. One `because` link per domain. */
export const DECISION_DOMAINS = ['ADS', 'STOCK', 'MARGIN', 'FUNNEL', 'CREATIVE', 'CUSTOMERS', 'TRACKING'] as const;
export type DecisionDomain = (typeof DECISION_DOMAINS)[number];

export type DecisionValueState = 'KNOWN' | 'PARTIAL' | 'UNKNOWN';

export interface DecisionTarget {
  /** Same vocabulary as a finding subject type, for example CAMPAIGN, AD, CREATIVE, PRODUCT, STORE. */
  type: string;
  /** Null means the whole store. */
  id: string | null;
  name: string | null;
}

/** The number to change, for example daily budget 50 → 35. */
export interface DecisionChange {
  /** Plain label of what changes, for example "Daily budget". */
  metric: string;
  from: number | null;
  to: number | null;
  /** A fraction: -0.3 means 30% lower. Null when from or to is unknown. */
  percent: number | null;
  unit: 'CURRENCY' | 'UNITS' | 'RATIO' | 'DAYS' | 'NUMBER';
  currency: string | null;
}

export interface DecisionMoneyAtStake {
  /** Conservative end. The ranking uses this. */
  low: number | null;
  expected: number | null;
  high: number | null;
  currency: string | null;
  /** UNKNOWN whenever the rule could not compute the amount. Never a zero standing in for "no idea". */
  state: DecisionValueState;
  horizonDays: number | null;
  /** One plain sentence on how the amount was worked out, or what is missing when UNKNOWN. */
  basis: string;
}

export interface DecisionBecause {
  domain: DecisionDomain;
  summary: string;
  /** Keys of the finding's evidence items that support the summary. */
  evidenceKeys: string[];
}

export interface DecisionBlocker {
  code: string;
  message: string;
}

/** A lower-precedence decision on the same entity, kept as a note instead of a second card. */
export interface DecisionAlternative {
  action: FindingDecisionAction;
  ruleId: string;
  summary: string;
}

/** What a rule hands over. The registry fills the target from the draft's entity when the rule leaves it out. */
export interface DecisionDraft {
  action: FindingDecisionAction;
  target?: DecisionTarget;
  change?: DecisionChange | null;
  moneyAtStake?: {
    low: number | null;
    expected: number | null;
    high: number | null;
    currency: string | null;
    /** Defaults to KNOWN when `expected` is a number, otherwise UNKNOWN. A rule passes PARTIAL when an input was missing. */
    state?: DecisionValueState;
    horizonDays?: number | null;
    basis: string;
  } | null;
  because?: DecisionBecause[];
  blockedBy?: DecisionBlocker[];
  reviewAfterDays?: number | null;
}

export interface FindingDecision {
  action: FindingDecisionAction;
  target: DecisionTarget;
  change: DecisionChange | null;
  moneyAtStake: DecisionMoneyAtStake;
  because: DecisionBecause[];
  blockedBy: DecisionBlocker[];
  reviewAfterDays: number | null;
  /** Lower-precedence decisions on the same target that were folded into this one. */
  alsoConsidered: DecisionAlternative[];
}
