import type {
  DecisionAlternative,
  DecisionChange,
  DecisionDraft,
  DecisionMoneyAtStake,
  DecisionTarget,
  DecisionValueState,
  FindingDecision,
  FindingDecisionAction,
} from './decision.types.js';

/**
 * Who wins when several rules give a decision for the same entity (AHM-250). Lower number wins.
 * Broken tracking and missing costs come first because every number below them is untrustworthy. A stock limit or a
 * "the ad is fine" hold beats a cut. A cut beats a scale.
 */
const PRECEDENCE: Record<FindingDecisionAction, number> = {
  FIX_TRACKING: 0,
  FILL_COSTS: 1,
  RESTOCK: 2,
  HOLD: 3,
  FIX_CHECKOUT: 4,
  FIX_LANDING: 5,
  FIX_CREATIVE: 6,
  CUT: 7,
  SCALE: 8,
};

export function decisionPrecedence(action: FindingDecisionAction): number {
  return PRECEDENCE[action];
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const finite = (value: number | null | undefined): number | null => (typeof value === 'number' && Number.isFinite(value) ? round2(value) : null);

/** The "we don't know" amount. Use it instead of leaving the field out. */
export function unknownMoney(basis: string): NonNullable<DecisionDraft['moneyAtStake']> {
  return { low: null, expected: null, high: null, currency: null, state: 'UNKNOWN', basis };
}

/**
 * An amount with a range. `low` is the conservative end, so ranking never overstates. Pass `partial` when an input was
 * missing and the amount covers only what could be measured.
 */
export function moneyRange(input: { low: number; expected: number; high: number; currency: string | null; horizonDays: number; basis: string; partial?: boolean }): NonNullable<DecisionDraft['moneyAtStake']> {
  return { low: input.low, expected: input.expected, high: input.high, currency: input.currency, state: input.partial ? 'PARTIAL' : 'KNOWN', horizonDays: input.horizonDays, basis: input.basis };
}

/** A change from one value to another, with the percent worked out. Percent stays null when either side is unknown or the start is 0. */
export function changeOf(input: { metric: string; from: number | null; to: number | null; unit: DecisionChange['unit']; currency?: string | null }): DecisionChange {
  const from = finite(input.from);
  const to = finite(input.to);
  const percent = from !== null && to !== null && from !== 0 ? Math.round(((to - from) / Math.abs(from)) * 10_000) / 10_000 : null;
  return { metric: input.metric, from, to, percent, unit: input.unit, currency: input.currency ?? null };
}

/**
 * Normalises a rule's money so the stored shape is always consistent: UNKNOWN has no numbers, the range is ordered
 * low ≤ expected ≤ high, and a missing end of the range falls back to `expected` rather than to a guess.
 */
export function normaliseMoney(money: DecisionDraft['moneyAtStake'] | undefined, fallbackCurrency: string | null): DecisionMoneyAtStake {
  if (!money) return { low: null, expected: null, high: null, currency: null, state: 'UNKNOWN', horizonDays: null, basis: 'No amount was worked out for this decision.' };
  const expected = finite(money.expected);
  const requested: DecisionValueState = money.state ?? (expected === null ? 'UNKNOWN' : 'KNOWN');
  if (requested === 'UNKNOWN' || expected === null) {
    return { low: null, expected: null, high: null, currency: money.currency ?? fallbackCurrency, state: 'UNKNOWN', horizonDays: money.horizonDays ?? null, basis: money.basis };
  }
  const [low = expected, mid = expected, high = expected] = [finite(money.low) ?? expected, expected, finite(money.high) ?? expected].sort((a, b) => a - b);
  return { low, expected: mid, high, currency: money.currency ?? fallbackCurrency, state: requested, horizonDays: money.horizonDays ?? null, basis: money.basis };
}

/** Turns a rule's decision draft into the stored decision. The target defaults to the draft's own entity. */
export function resolveDecision(draft: DecisionDraft, fallbackTarget: DecisionTarget, fallbackCurrency: string | null): FindingDecision {
  return {
    action: draft.action,
    target: draft.target ?? fallbackTarget,
    change: draft.change ?? null,
    moneyAtStake: normaliseMoney(draft.moneyAtStake, fallbackCurrency),
    because: draft.because ?? [],
    blockedBy: draft.blockedBy ?? [],
    reviewAfterDays: draft.reviewAfterDays ?? null,
    alsoConsidered: [],
  };
}

interface HasDecision {
  ruleId: string;
  subject: { type: string; id: string | null };
  decision: FindingDecision | null;
  why: string;
}

const targetKey = (decision: FindingDecision) => `${decision.target.type}:${decision.target.id ?? ''}`;

const lowMoney = (decision: FindingDecision) => (decision.moneyAtStake.state === 'UNKNOWN' ? Number.NEGATIVE_INFINITY : (decision.moneyAtStake.low ?? Number.NEGATIVE_INFINITY));

/**
 * One decision per entity. When two findings carry a decision for the same target, the one with the higher precedence keeps
 * its decision, and the other finding stays as a plain finding (its decision removed, so nothing about the finding key or
 * history changes) with a note on the winner. Equal precedence: the larger conservative amount wins (a known one before an unknown one), then arrival order.
 */
export function resolveDecisionPrecedence<T extends HasDecision>(findings: readonly T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const finding of findings) {
    if (!finding.decision) continue;
    const key = targetKey(finding.decision);
    const group = groups.get(key);
    if (group) group.push(finding);
    else groups.set(key, [finding]);
  }
  const demoted = new Set<T>();
  const notes = new Map<T, DecisionAlternative[]>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const ordered = group
      .map((finding, index) => ({ finding, index }))
      .sort((a, b) => {
        const byAction = decisionPrecedence(a.finding.decision!.action) - decisionPrecedence(b.finding.decision!.action);
        if (byAction !== 0) return byAction;
        const byMoney = lowMoney(b.finding.decision!) - lowMoney(a.finding.decision!);
        // Two unknown amounts give NaN; a known amount always comes before an unknown one.
        if (byMoney !== 0 && !Number.isNaN(byMoney)) return byMoney;
        return a.index - b.index;
      })
      .map((entry) => entry.finding);
    const [winner, ...losers] = ordered;
    if (!winner) continue;
    const alternatives = losers.map((loser): DecisionAlternative => ({ action: loser.decision!.action, ruleId: loser.ruleId, summary: loser.why }));
    for (const loser of losers) demoted.add(loser);
    notes.set(winner, alternatives);
  }
  return findings.map((finding) => {
    if (demoted.has(finding)) return { ...finding, decision: null };
    const alternatives = notes.get(finding);
    if (alternatives && finding.decision) return { ...finding, decision: { ...finding.decision, alsoConsidered: alternatives } };
    return finding;
  });
}
