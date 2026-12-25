import { addDateDays } from '../../../lib/store-dates.js';

/**
 * Did the advice work (AHM-254)? The decisions that change money or stock — cut, scale, restock — are measured again after the
 * review date. This file holds the pure parts: which windows are compared and how a verdict is reached. Reading the numbers is
 * done by a measurer registered from the module that owns them (ads, inventory), because those sit above this layer.
 */
export const OUTCOME_ACTIONS = ['CUT', 'SCALE', 'RESTOCK'] as const;
export type OutcomeAction = (typeof OUTCOME_ACTIONS)[number];
export const isOutcomeAction = (action: string): action is OutcomeAction => (OUTCOME_ACTIONS as readonly string[]).includes(action);

export const OUTCOME_VERDICTS = ['PENDING', 'WORKED', 'DID_NOT_WORK', 'INCONCLUSIVE'] as const;
export type OutcomeVerdict = (typeof OUTCOME_VERDICTS)[number];

/** Store-local dates, both inclusive. */
export interface OutcomeWindow {
  from: string;
  to: string;
}

export interface OutcomeTarget {
  type: string;
  id: string | null;
  name: string | null;
}

/** The same numbers read for two windows. A number that could not be worked out is null, never 0. */
export interface OutcomeSnapshot {
  window: OutcomeWindow;
  currency: string | null;
  values: Record<string, number | null>;
  /** Things that make the comparison unsafe (another change in the window, too little data). Each is a plain sentence. */
  caveats: string[];
  /** The amounts were worked out from sales without the tax inside prices (docs/SALES_WITHOUT_TAX.md). Absent means with it. */
  salesWithoutTax?: true;
}

/** The two snapshots count sales differently, so no change between them means anything. */
export const taxRuleChanged = (before: OutcomeSnapshot, after: OutcomeSnapshot) => (before.salesWithoutTax === true) !== (after.salesWithoutTax === true);

export interface OutcomeMeasureInput {
  storeId: string;
  action: OutcomeAction;
  target: OutcomeTarget;
  window: OutcomeWindow;
  /** The store-local day the decision was marked Done. */
  doneOn: string;
  now: Date;
}

export interface OutcomeMeasurer {
  readonly actions: readonly OutcomeAction[];
  snapshot(input: OutcomeMeasureInput): Promise<OutcomeSnapshot>;
}

/** Shortest and longest window compared. A week is the smallest span that holds every weekday once. */
export const OUTCOME_MIN_DAYS = 7;
export const OUTCOME_MAX_DAYS = 28;

export interface OutcomeWindows {
  days: number;
  before: OutcomeWindow;
  after: OutcomeWindow;
  /** The first store-local day on which every day of the `after` window is complete. */
  reviewOn: string;
}

/** The window before Done and the window after it have the same length, so a week is compared with a week. Done day itself is left out of both. */
export function outcomeWindows(doneOn: string, reviewAfterDays: number | null): OutcomeWindows {
  const days = Math.min(OUTCOME_MAX_DAYS, Math.max(OUTCOME_MIN_DAYS, Math.round(reviewAfterDays ?? OUTCOME_MIN_DAYS)));
  return {
    days,
    before: { from: addDateDays(doneOn, -days), to: addDateDays(doneOn, -1) },
    after: { from: addDateDays(doneOn, 1), to: addDateDays(doneOn, days) },
    reviewOn: addDateDays(doneOn, days + 1),
  };
}

export interface OutcomeJudgement {
  verdict: Exclude<OutcomeVerdict, 'PENDING'>;
  summary: string;
  note: string | null;
}

/** Spend must move by at least this share for the advice to count as followed. */
export const OUTCOME_MIN_SPEND_MOVE = 0.1;
/** A raise counts as followed from this much extra spend. */
export const OUTCOME_MIN_RAISE = 0.05;
/** After a raise, the credited return may slip by this much and still count as held. */
export const OUTCOME_ROAS_HELD = 0.85;
/** After a cut, blended return may slip by this much and still count as unchanged. */
const BLENDED_ROAS_SLACK = 0.98;
/** Contribution may move by this share of the earlier ad spend before it counts as a real change. */
const CONTRIBUTION_NOISE = 0.05;
/** Units sold may fall by this much after a restock before the gap is blamed on demand. */
const UNITS_HELD = 0.9;

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const num = (value: number | null | undefined): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const pct = (change: number) => `${change >= 0 ? '+' : '−'}${Math.abs(round(change * 100, 0))}%`;
const money = (value: number, currency: string | null) => `${round(value)}${currency ? ` ${currency}` : ''}`;
const name = (target: OutcomeTarget) => target.name ?? (target.type === 'CAMPAIGN' ? 'the campaign' : target.type === 'VARIANT' ? 'the product variant' : 'the target');

const inconclusive = (summary: string, note: string | null = null): OutcomeJudgement => ({ verdict: 'INCONCLUSIVE', summary, note });

/**
 * The verdict for one decision, from the same numbers before and after. Never guesses: an unknown number, a window with too little
 * data or another big change in the window gives INCONCLUSIVE with the reason.
 */
export function judgeOutcome(action: OutcomeAction, target: OutcomeTarget, before: OutcomeSnapshot, after: OutcomeSnapshot): OutcomeJudgement {
  if (action !== 'RESTOCK' && taxRuleChanged(before, after))
    return inconclusive('Sales were counted with VAT in one period and without it in the other, so the two cannot be compared.', 'TAX_RULE_CHANGED');
  const disturbed = after.caveats[0];
  if (disturbed) return inconclusive(`Too early to say: ${disturbed}`, disturbed);
  if (action === 'CUT') return judgeCut(target, before, after);
  if (action === 'SCALE') return judgeScale(target, before, after);
  return judgeRestock(target, before, after);
}

function judgeCut(target: OutcomeTarget, before: OutcomeSnapshot, after: OutcomeSnapshot): OutcomeJudgement {
  const currency = after.currency ?? before.currency;
  const spendBefore = num(before.values.spend);
  const spendAfter = num(after.values.spend);
  if (spendBefore === null || spendBefore <= 0 || spendAfter === null) return inconclusive(`Spend on ${name(target)} was not known for both periods, so the cut cannot be measured.`);
  const spendChange = spendAfter / spendBefore - 1;
  if (spendChange > -OUTCOME_MIN_SPEND_MOVE) {
    return inconclusive(`Spend on ${name(target)} moved ${pct(spendChange)} (${money(spendBefore, currency)} to ${money(spendAfter, currency)}), so the cut does not look like it was made.`);
  }
  const contributionBefore = num(before.values.blendedContribution);
  const contributionAfter = num(after.values.blendedContribution);
  const roasBefore = num(before.values.blendedRoas);
  const roasAfter = num(after.values.blendedRoas);
  if (contributionBefore === null || contributionAfter === null || roasBefore === null || roasAfter === null) {
    return inconclusive(`Spend on ${name(target)} fell ${pct(spendChange)}, but profit after ads could not be worked out for both periods (costs are missing), so Metrico cannot say whether it helped.`);
  }
  const noise = CONTRIBUTION_NOISE * (num(before.values.blendedSpend) ?? 0);
  const delta = contributionAfter - contributionBefore;
  const figures = `Spend on ${name(target)} ${pct(spendChange)} (${money(spendBefore, currency)} to ${money(spendAfter, currency)}). Profit after ads across all campaigns ${money(contributionBefore, currency)} to ${money(contributionAfter, currency)}; credited return ${round(roasBefore)} to ${round(roasAfter)}.`;
  if (delta < -noise) return { verdict: 'DID_NOT_WORK', summary: `${figures} Profit fell by ${money(-delta, currency)}.`, note: null };
  if (roasAfter >= roasBefore * BLENDED_ROAS_SLACK) return { verdict: 'WORKED', summary: `${figures} Profit ${delta >= 0 ? 'rose' : 'held'} and the return held or improved.`, note: null };
  return inconclusive(`${figures} Profit held but the credited return slipped, so the result is mixed.`);
}

function judgeScale(target: OutcomeTarget, before: OutcomeSnapshot, after: OutcomeSnapshot): OutcomeJudgement {
  const currency = after.currency ?? before.currency;
  const spendBefore = num(before.values.spend);
  const spendAfter = num(after.values.spend);
  if (spendBefore === null || spendBefore <= 0 || spendAfter === null) return inconclusive(`Spend on ${name(target)} was not known for both periods, so the raise cannot be measured.`);
  const spendChange = spendAfter / spendBefore - 1;
  if (spendChange < OUTCOME_MIN_RAISE) {
    return inconclusive(`Spend on ${name(target)} moved ${pct(spendChange)} (${money(spendBefore, currency)} to ${money(spendAfter, currency)}), so the raise does not look like it was made.`);
  }
  const roasBefore = num(before.values.creditedRoas);
  const roasAfter = num(after.values.creditedRoas);
  if (roasBefore === null || roasBefore <= 0 || roasAfter === null) return inconclusive(`Spend on ${name(target)} rose ${pct(spendChange)}, but Metrico's own credited return was not known for both periods, so it cannot say whether the return held.`);
  const roasChange = roasAfter / roasBefore - 1;
  const held = roasAfter >= roasBefore * OUTCOME_ROAS_HELD;
  const base = `Spend on ${name(target)} ${pct(spendChange)} (${money(spendBefore, currency)} to ${money(spendAfter, currency)}). Credited return ${round(roasBefore)} to ${round(roasAfter)} (${pct(roasChange)}).`;
  if (!held) return { verdict: 'DID_NOT_WORK', summary: `${base} The return fell more than the 15% allowed.`, note: null };
  const contributionBefore = num(before.values.contribution);
  const contributionAfter = num(after.values.contribution);
  if (contributionBefore === null || contributionAfter === null) return inconclusive(`${base} The return held, but profit after ads could not be worked out for both periods.`);
  const extra = contributionAfter - contributionBefore;
  if (extra > 0) return { verdict: 'WORKED', summary: `${base} Profit after ads rose by ${money(extra, currency)} for the same number of days.`, note: null };
  return { verdict: 'DID_NOT_WORK', summary: `${base} The return held but profit after ads did not rise (${money(contributionBefore, currency)} to ${money(contributionAfter, currency)}).`, note: null };
}

function judgeRestock(target: OutcomeTarget, before: OutcomeSnapshot, after: OutcomeSnapshot): OutcomeJudgement {
  const observed = num(after.values.daysObserved);
  const days = Math.round((Date.parse(`${after.window.to}T00:00:00Z`) - Date.parse(`${after.window.from}T00:00:00Z`)) / 86_400_000) + 1;
  if (observed === null || observed < Math.ceil(days / 2)) return inconclusive(`Stock for ${name(target)} was captured on ${observed ?? 0} of ${days} days, which is too few to say whether it ran out.`);
  const unitsBefore = num(before.values.unitsSold);
  const unitsAfter = num(after.values.unitsSold);
  const emptyDays = num(after.values.stockOutDays);
  if (emptyDays === null || unitsBefore === null || unitsAfter === null) return inconclusive(`Units sold or stock for ${name(target)} could not be read for both periods.`);
  const base = `${name(target)} sold ${unitsBefore} units in the ${days} days before and ${unitsAfter} in the ${days} days after.`;
  if (emptyDays > 0) return { verdict: 'DID_NOT_WORK', summary: `${base} It was out of stock on ${emptyDays} of ${observed} days.`, note: null };
  if (unitsBefore === 0 && unitsAfter === 0) return inconclusive(`${base} Nothing sold either side, so the restock cannot be judged.`);
  if (unitsAfter >= unitsBefore * UNITS_HELD) return { verdict: 'WORKED', summary: `${base} It stayed in stock on every day observed.`, note: null };
  return inconclusive(`${base} It stayed in stock but sold less, so the drop is demand, not supply.`);
}
