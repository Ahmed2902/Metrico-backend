import type { StoredFinding } from '../intelligence/index.js';

/**
 * The few decisions that matter most, ranked by money (AHM-252, project 12). Pure: no reads, no clock.
 *
 * Order, and why:
 *  1. Priced decisions in the store's currency, by the conservative end of the money range (`low`), highest first.
 *  2. Priced decisions in any other currency, grouped by currency, each group by its own `low`. Amounts in different
 *     currencies are never compared or added.
 *  3. Decisions that cannot be priced yet, by severity, then confidence. Labelled "can't price this yet".
 * Ties break on confidence, then severity, then id, so the order never flickers between runs.
 */

export const TOP_DEFAULT = 5;
export const TOP_MAX = 10;

const SEVERITY: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };
const CONFIDENCE: Record<string, number> = { HIGH: 3, MEDIUM: 2, LOW: 1 };
const ORDINAL = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

export type TopPricing = 'PRICED' | 'UNPRICED';
export interface TopEntry {
  finding: StoredFinding;
  rank: number;
  pricing: TopPricing;
  rankReason: string;
}

const priced = (finding: StoredFinding) => {
  const money = finding.decision?.moneyAtStake;
  return money && money.state !== 'UNKNOWN' && money.low !== null && money.currency !== null ? { low: money.low, currency: money.currency } : null;
};

const roundMoney = (value: number) => Math.round(value).toLocaleString('en-US');
const period = (days: number | null) => (days === 7 ? 'a week' : days === 30 ? 'a month' : days ? `over ${days} days` : '');

function reasonFor(finding: StoredFinding, position: number, includeMoney: boolean): string {
  const lead = `Ranked ${ORDINAL[position] ?? `#${position + 1}`}`;
  const confidence = `${finding.confidence.level.toLowerCase()} confidence`;
  const money = priced(finding);
  if (!money) return `${lead}: can't price this yet, so it comes after the priced ones; ${finding.severity.toLowerCase()} severity, ${confidence}.`;
  if (!includeMoney) return `${lead}: one of the larger amounts at stake, ${confidence}.`;
  const decision = finding.decision!.moneyAtStake;
  const partial = decision.state === 'PARTIAL' ? ', based on partial data' : '';
  const when = period(decision.horizonDays);
  return `${lead}: at least ${roundMoney(money.low)} ${money.currency}${when ? ` ${when}` : ''} at stake${partial}, ${confidence}.`;
}

export function rankTop(findings: StoredFinding[], storeCurrency: string, limit: number, includeMoney: boolean): TopEntry[] {
  const withDecision = findings.filter((f) => f.decision !== null);
  const bySeverityConfidence = (a: StoredFinding, b: StoredFinding) =>
    (CONFIDENCE[b.confidence.level] ?? 0) - (CONFIDENCE[a.confidence.level] ?? 0) || (SEVERITY[b.severity] ?? 0) - (SEVERITY[a.severity] ?? 0) || a.id.localeCompare(b.id);
  const byLow = (a: StoredFinding, b: StoredFinding) => priced(b)!.low - priced(a)!.low || bySeverityConfidence(a, b);

  const pricedOnes = withDecision.filter((f) => priced(f) !== null);
  const own = pricedOnes.filter((f) => priced(f)!.currency === storeCurrency).sort(byLow);
  const otherCurrencies = [...new Set(pricedOnes.map((f) => priced(f)!.currency).filter((c) => c !== storeCurrency))].sort();
  const others = otherCurrencies.flatMap((currency) => pricedOnes.filter((f) => priced(f)!.currency === currency).sort(byLow));
  const unpriced = withDecision
    .filter((f) => priced(f) === null)
    .sort((a, b) => (SEVERITY[b.severity] ?? 0) - (SEVERITY[a.severity] ?? 0) || (CONFIDENCE[b.confidence.level] ?? 0) - (CONFIDENCE[a.confidence.level] ?? 0) || a.id.localeCompare(b.id));

  return [...own, ...others, ...unpriced].slice(0, limit).map((finding, index) => ({
    finding,
    rank: index + 1,
    pricing: priced(finding) ? 'PRICED' : 'UNPRICED',
    rankReason: reasonFor(finding, index, includeMoney),
  }));
}

/** A decision as a Viewer may see it: the action and target stay, every amount goes. */
export function scrubDecisionMoney<T extends { decision: StoredFinding['decision']; impact: StoredFinding['impact'] }>(finding: T): T {
  if (!finding.decision) return { ...finding, impact: { ...finding.impact, amount: null, low: null, high: null, basis: null, currency: null, state: 'UNKNOWN' } };
  const { moneyAtStake, change } = finding.decision;
  return {
    ...finding,
    impact: { ...finding.impact, amount: null, low: null, high: null, basis: null, currency: null, state: 'UNKNOWN' },
    decision: {
      ...finding.decision,
      change: change ? { ...change, from: null, to: null, currency: null } : null,
      moneyAtStake: { low: null, expected: null, high: null, currency: null, state: 'UNKNOWN', horizonDays: moneyAtStake.horizonDays, basis: '' },
    },
  };
}
