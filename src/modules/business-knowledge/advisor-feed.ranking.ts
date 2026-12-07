import type { StoredFinding } from '../intelligence/index.js';

export interface RankGoals {
  targetMarginPercent: number | null;
  targetCostPerOrder: number | null;
  targetRoas: number | null;
  monthlyRevenueTarget: number | null;
}
export interface RankReason {
  code: 'ROAS_BELOW_TARGET' | 'COST_PER_ORDER_ABOVE_TARGET' | 'MARGIN_BELOW_TARGET';
  message: string;
  boost: number;
}
export interface Rank {
  /** The rule's own 0..1 impact score. */
  impactScore: number;
  /** What the goals added. Zero when no goal applies or none is set. */
  boost: number;
  /** impactScore plus boost, at most 1. The feed sorts on this. */
  score: number;
  reasons: RankReason[];
}

const MAX_BOOST = 0.4;
const SEVERITY_WEIGHT: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };
/** Rules whose finding means contribution after ads is at or below zero, which is under any positive margin target. */
const MARGIN_RULES = new Set(['provider_roas_margin_trap', 'unified_product_paid_demand_negative_contribution']);
const ROAS_KEYS = ['current.roas', 'providerRoas'];

const known = (finding: StoredFinding, keys: string[]): number | null => {
  for (const key of keys) {
    const item = finding.evidence.find((e) => e.key === key);
    if (item && item.state !== 'UNKNOWN' && typeof item.value === 'number') return item.value;
  }
  return null;
};
const round = (value: number) => Math.round(value * 100) / 100;

/** How much a merchant's goals raise a finding. Nothing is added unless the goal is set and the evidence is known. */
export function rankOne(finding: StoredFinding, goals: RankGoals | null, storeCurrency: string): Rank {
  const reasons: RankReason[] = [];
  if (goals) {
    const roas = known(finding, ROAS_KEYS);
    if (goals.targetRoas !== null && goals.targetRoas > 0 && roas !== null && roas < goals.targetRoas) {
      reasons.push({ code: 'ROAS_BELOW_TARGET', message: `ROAS ${round(roas)} is below your target of ${goals.targetRoas}`, boost: 0.25 });
    }
    // A cost per order is money, so it is only compared in the store's own currency.
    const cpa = known(finding, ['current.cpa']);
    const sameCurrency = !finding.impact.currency || finding.impact.currency === storeCurrency;
    if (goals.targetCostPerOrder !== null && goals.targetCostPerOrder > 0 && cpa !== null && sameCurrency && cpa > goals.targetCostPerOrder) {
      reasons.push({ code: 'COST_PER_ORDER_ABOVE_TARGET', message: `Cost per order ${round(cpa)} ${storeCurrency} is above your target of ${goals.targetCostPerOrder} ${storeCurrency}`, boost: 0.2 });
    }
    if (goals.targetMarginPercent !== null && goals.targetMarginPercent > 0 && MARGIN_RULES.has(finding.ruleId)) {
      reasons.push({ code: 'MARGIN_BELOW_TARGET', message: `Contribution after ads is at or below zero, under your ${goals.targetMarginPercent}% margin target`, boost: 0.3 });
    }
  }
  const boost = Math.min(MAX_BOOST, reasons.reduce((sum, r) => sum + r.boost, 0));
  return { impactScore: finding.impact.score, boost, score: Math.min(1, finding.impact.score + boost), reasons };
}

/** Impact first (raised by goals when set), then confidence, then severity. The id breaks ties so the order is stable. */
export function rankFindings(findings: StoredFinding[], goals: RankGoals | null, storeCurrency: string): Array<{ finding: StoredFinding; rank: Rank }> {
  return findings
    .map((finding) => ({ finding, rank: rankOne(finding, goals, storeCurrency) }))
    .sort(
      (a, b) =>
        b.rank.score - a.rank.score ||
        b.finding.confidence.score - a.finding.confidence.score ||
        (SEVERITY_WEIGHT[b.finding.severity] ?? 0) - (SEVERITY_WEIGHT[a.finding.severity] ?? 0) ||
        a.finding.id.localeCompare(b.finding.id),
    );
}
