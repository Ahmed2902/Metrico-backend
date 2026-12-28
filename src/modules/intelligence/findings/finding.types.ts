import type { RecommendationCategory, RecommendationDraft, RecommendationEntityType } from '../intelligence.types.js';
import type { FindingDecision } from './decision.types.js';

export type { FindingDecision } from './decision.types.js';

/** Where a finding belongs in the product. Delivery stays empty until the courier projects add rules. */
export type FindingArea = 'ADS' | 'PRODUCTS' | 'MONEY' | 'DELIVERY' | 'CUSTOMERS' | 'DATA_QUALITY';
export const FINDING_AREAS: readonly FindingArea[] = ['ADS', 'PRODUCTS', 'MONEY', 'DELIVERY', 'CUSTOMERS', 'DATA_QUALITY'];

/** START HERE v2 value states. A missing number is UNKNOWN, never 0. */
export type ValueState = 'KNOWN' | 'PARTIAL' | 'UNKNOWN';
export type EvidenceUnit = 'CURRENCY' | 'RATIO' | 'COUNT' | 'DAYS' | 'NUMBER' | 'TEXT' | 'DATE';

export interface EvidenceItem {
  /** Dotted path inside the rule's evidence, for example `current.roas` or `changes.cpa`. */
  key: string;
  label: string;
  value: number | string | boolean | null;
  unit: EvidenceUnit;
  state: ValueState;
  /** Plain-language source, for example "Meta (provider-reported)". */
  source: string;
  /** One short sentence on what the number means and how it is worked out. Null when there is no standard wording. */
  explanation: string | null;
  /** The same number in the comparison period (or the earlier week), when the rule measured one. Null otherwise. */
  previous: { value: number | string | boolean | null; state: ValueState } | null;
  /** Movement from `previous` to `value`. Null when either side is not a known number. `percent` is a fraction (0.2 = 20%). */
  change: { absolute: number; percent: number | null } | null;
}

export type FindingConfidence = 'HIGH' | 'MEDIUM' | 'LOW';
export type CourierMode = 'none' | 'bosta';

export interface FindingSubject {
  type: RecommendationEntityType;
  /** Metrico id, or the provider id when there is no Metrico row. Null means the whole store. */
  id: string | null;
  name: string | null;
}

export interface FindingImpact {
  /** Money at stake. Null (UNKNOWN) unless the rule can compute it. Never invented. */
  amount: number | null;
  /** The careful and the high end, and the days the amount is for. Missing on findings stored before they were kept. */
  low?: number | null;
  high?: number | null;
  horizonDays?: number | null;
  /** How the amount was worked out, or why there is none. Kept here because a finding can lose its decision to another one. */
  basis?: string | null;
  currency: string | null;
  state: ValueState;
  /** The rule's 0..1 ordering score. It is not money. */
  score: number;
}

/**
 * One Advisor signal. Advice only: there is deliberately no field for an action on an external platform.
 */
export interface Finding {
  id: string;
  area: FindingArea;
  ruleId: string;
  ruleVersion: string;
  category: RecommendationCategory;
  severity: RecommendationDraft['severity'];
  subject: FindingSubject;
  title: string;
  why: string;
  /** How the finding was worked out, in plain steps the merchant can follow. */
  explanation: { summary: string; steps: string[] };
  /** What the merchant could do, as advice. Null when the rule gives none. Metrico never acts on an ad platform. */
  suggestion: string | null;
  /**
   * What to do, to which named entity, by how much, and what it is worth (AHM-250). Null when the rule gives no decision.
   * Rows stored before decisions existed have no field at all; the repository reads them as null.
   */
  decision: FindingDecision | null;
  impact: FindingImpact;
  confidence: { level: FindingConfidence; score: number; limitations: Array<{ code: string; message: string }> };
  evidence: EvidenceItem[];
  /** What to look at next, in the merchant's words. */
  nextCheck: string;
  freshness: { observationStart: string; observationEnd: string; comparisonStart: string | null; comparisonEnd: string | null; evaluatedAt: string };
  courierMode: CourierMode;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface FindingContext {
  storeId: string;
  now: Date;
  courierMode: CourierMode;
  /** Entity names the rule did not carry. Optional. */
  names?: ReadonlyMap<string, string>;
}

/** A rule registered by a domain. `ruleId` ending in `*` matches by prefix (the unified decision rules are generated). */
export interface FindingRuleDescriptor {
  ruleId: string;
  area: FindingArea;
  /** Owning domain, for example `advertising` or `commerce`. */
  domain: string;
  /** What the rule does, one line, for the registry listing and docs. */
  description: string;
  nextCheck: string;
  /** A courier-only rule. It never runs, and its findings are hidden, for a store without a courier. */
  requiresCourier?: boolean;
}
