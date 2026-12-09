/**
 * Creative rules (AHM-263, project 12). Pure: per-creative reads go in, decision drafts come out. Advice only: Metrico never
 * edits an ad. Platform numbers only: there is no frame analysis and no AI, so every finding says it rests on checkpoints the
 * platform reports and not on a second-by-second view.
 *
 * The three funnel rules are one chain, so a creative is judged at the first stage that fails and never twice:
 *
 *   creative_hook_weak      FIX_CREATIVE  the opening is not stopping people (hook rate far below its baseline)
 *   creative_body_weak      FIX_CREATIVE  the hook is fine, but viewers leave before the end (hold rate far below)
 *   creative_cta_weak       FIX_CREATIVE  viewers stay (or it is an image), but few click (click rate far below)
 *   creative_fatigue        FIX_CREATIVE  three weeks of rising frequency while click or hook rate falls
 *   creative_spend_concentration FIX_CREATIVE  one older creative carries most of a platform's creative spend
 *   creative_winner_scale   SCALE         a creative beats its baseline at every stage and has enough credited orders
 *
 * The baseline is the store's own creatives on the same product, platform, objective and media with enough evidence. With fewer
 * than three of them, the creative is compared with its own earlier weeks. With neither, there is no finding: Metrico does not
 * invent a benchmark. A creative whose evidence is LOW never gets a finding.
 */
import { ADS_DECISION_CONFIG } from '../ads/index.js';
import { unknownMoney, type DecisionBecause, type DecisionDraft, type RecommendationDraft, type RecommendationLimitation } from '../intelligence/index.js';
import { MIN_IMPRESSIONS_FOR_RATES } from './creative-analysis.js';
import { CHECKPOINT_LIMIT, type CreativeReadModel, type CreativeWeek } from './creative-read-model.js';

export const CREATIVE_RULE_VERSION = '1';

export const CREATIVE_RULES_CONFIG = {
  /** Weak: below this share of the baseline. Strong: at or above `strongFactor` times it. */
  weakFactor: 0.75,
  strongFactor: 1.2,
  /** Peers needed before the store's own creatives are the baseline. */
  minPeers: 3,
  /** Earlier weeks needed before the creative's own history is the baseline. */
  minOwnWeeks: 2,
  /** Fatigue: frequency up at least this much over three weeks (each week higher), and the click or hook rate down this much. */
  fatigueFrequencyRise: 0.2,
  fatigueRateDrop: 0.2,
  /** Concentration: this share of a platform's creative spend on one creative at least this old. */
  concentrationShare: 0.7,
  concentrationMinAgeDays: 14,
  /** Winner: the same minimum of orders credited by the Metrico pixel the campaign rules need before a raise. */
  minCreditedOrdersForScale: ADS_DECISION_CONFIG.minCreditedOrdersForScale,
  reviewAfterDays: 7,
} as const;

export interface CreativeRulesInput {
  reads: readonly CreativeReadModel[];
  window: { currentStart: Date; currentEnd: Date; comparisonStart: Date; comparisonEnd: Date };
  /** Creatives whose product's stock would run out before a reorder, or whose stock is unknown: never a SCALE (AHM-258). */
  stockBlocked?: ReadonlyMap<string, 'RUNS_OUT' | 'UNKNOWN'>;
}

interface Baseline {
  kind: 'PEERS' | 'OWN_HISTORY';
  value: number;
  /** Peers, or earlier weeks. */
  n: number;
}

const round = (value: number, places = 3) => Math.round(value * 10 ** places) / 10 ** places;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const pct = (value: number) => `${Math.round(value * 1000) / 10}%`;
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

type Pick = { read: (r: CreativeReadModel) => number | null; week: (w: CreativeWeek) => number | null };
const HOOK: Pick = { read: (r) => r.video?.hookRate ?? null, week: (w) => w.hookRate };
const HOLD: Pick = { read: (r) => r.video?.holdRate ?? null, week: (w) => w.holdRate };
const CLICK: Pick = { read: (r) => r.current.ctr, week: (w) => w.ctr };

function baselineFor(target: CreativeReadModel, all: readonly CreativeReadModel[], pick: Pick): Baseline | null {
  const peers = all.filter(
    (other) =>
      other.creativeId !== target.creativeId &&
      other.provider === target.provider &&
      other.media === target.media &&
      target.objective !== null && other.objective === target.objective &&
      target.productId !== null && other.productId === target.productId &&
      other.evidence.level !== 'LOW' &&
      pick.read(other) !== null,
  );
  if (peers.length >= CREATIVE_RULES_CONFIG.minPeers) return { kind: 'PEERS', value: median(peers.map((p) => pick.read(p)!)), n: peers.length };
  const earlier = target.series.slice(0, -1).filter((w) => w.impressions >= MIN_IMPRESSIONS_FOR_RATES && pick.week(w) !== null);
  if (earlier.length >= CREATIVE_RULES_CONFIG.minOwnWeeks) return { kind: 'OWN_HISTORY', value: median(earlier.map((w) => pick.week(w)!)), n: earlier.length };
  return null;
}

const weak = (value: number | null, base: Baseline | null) => value !== null && base !== null && base.value > 0 && value < base.value * CREATIVE_RULES_CONFIG.weakFactor;
const okay = (value: number | null, base: Baseline | null) => value !== null && base !== null && value >= base.value;
const strong = (value: number | null, base: Baseline | null) => value !== null && base !== null && base.value > 0 && value >= base.value * CREATIVE_RULES_CONFIG.strongFactor;
const baselineText = (base: Baseline) => (base.kind === 'PEERS' ? `the median of ${base.n} comparable creatives for the same product` : `its own earlier ${base.n} weeks`);
const label = (read: CreativeReadModel) => read.name ?? read.title ?? 'this creative';
const seconds = (n: number | null) => (n === null ? null : `${Math.round(n * 10) / 10}s`);

function baseDraft(read: CreativeReadModel, input: CreativeRulesInput, extra: RecommendationLimitation[] = []) {
  const limitations: RecommendationLimitation[] = [...extra];
  if (read.media === 'VIDEO') limitations.push({ code: 'PLATFORM_CHECKPOINTS_ONLY', message: CHECKPOINT_LIMIT });
  for (const limit of read.evidence.limits) {
    if (limit !== CHECKPOINT_LIMIT) limitations.push({ code: 'CREATIVE_EVIDENCE_LIMIT', message: limit });
  }
  return {
    ruleVersion: CREATIVE_RULE_VERSION,
    entityType: 'CREATIVE' as const,
    entityId: read.creativeId,
    externalEntityId: null,
    entityName: label(read),
    attributionPrecision: 'PROVIDER_REPORTED' as const,
    evidenceQuality: read.evidence.level,
    limitations,
    observationStart: input.window.currentStart,
    observationEnd: input.window.currentEnd,
    comparisonStart: input.window.comparisonStart,
    comparisonEnd: input.window.comparisonEnd,
  };
}

const confidence = (read: CreativeReadModel, base: Baseline | null) =>
  clamp01((read.evidence.level === 'HIGH' ? 0.8 : 0.65) - (base?.kind === 'OWN_HISTORY' ? 0.05 : 0));

const creativeBecause = (summary: string, evidenceKeys: string[]): DecisionBecause => ({ domain: 'CREATIVE', summary, evidenceKeys });
const adsBecause = (read: CreativeReadModel): DecisionBecause => ({
  domain: 'ADS',
  summary: `${label(read)} spent ${round(read.current.spend, 2)} ${read.currency ?? ''} last week${read.current.spendShare === null ? '' : `, ${pct(read.current.spendShare)} of this platform's creative spend`}.`.replace('  ', ' '),
  evidenceKeys: ['creative.weekSpend', 'creative.spendShare'],
});

function evidenceOf(read: CreativeReadModel, extra: Record<string, unknown>) {
  return {
    source: read.provider === 'META' ? 'META_VIDEO_INSIGHTS' : 'PLATFORM_INSIGHTS',
    currency: read.currency,
    creative: {
      weekSpend: read.current.spend,
      spendShare: read.current.spendShare,
      impressions: read.current.impressions,
      ageDays: read.ageDays,
      frequency: read.current.frequency,
      clickRate: read.current.ctr,
      hookRate: read.video?.hookRate ?? null,
      holdRate: read.video?.holdRate ?? null,
      videoLengthSeconds: read.video?.lengthSeconds ?? null,
    },
    ...extra,
    interpretation: 'Observed platform checkpoints, not a reading of the footage itself.',
  };
}

function fixDecision(read: CreativeReadModel, because: DecisionBecause[]): DecisionDraft {
  return {
    action: 'FIX_CREATIVE',
    change: null,
    // The size of a creative's effect on sales cannot be worked out in advance, so the amount stays Unknown, never 0.
    moneyAtStake: unknownMoney('How much a better creative would earn cannot be worked out before it runs. The amount at risk is this creative’s weekly spend.'),
    because: [...because, adsBecause(read)],
    blockedBy: [],
    reviewAfterDays: CREATIVE_RULES_CONFIG.reviewAfterDays,
  };
}

const impactOf = (read: CreativeReadModel) => clamp01(0.3 + (read.current.spendShare ?? 0) * 0.6);

interface Stage {
  hook: Baseline | null;
  hold: Baseline | null;
  click: Baseline | null;
}

function stageOf(read: CreativeReadModel, all: readonly CreativeReadModel[]): Stage {
  return { hook: read.media === 'VIDEO' ? baselineFor(read, all, HOOK) : null, hold: read.media === 'VIDEO' ? baselineFor(read, all, HOLD) : null, click: baselineFor(read, all, CLICK) };
}

function hookWeakDraft(read: CreativeReadModel, input: CreativeRulesInput, base: Baseline): RecommendationDraft {
  const hook = read.video!.hookRate!;
  const seconds3 = read.video!.hookSeconds;
  return {
    ...baseDraft(read, input),
    ruleId: 'creative_hook_weak',
    category: 'VIDEO_RETENTION',
    severity: read.current.spendShare !== null && read.current.spendShare >= 0.3 ? 'HIGH' : 'MEDIUM',
    title: `${label(read)}: the opening is not stopping people`,
    summary: `Only ${pct(hook)} of impressions became ${seconds3}-second views, against ${pct(base.value)} for ${baselineText(base)}.`,
    suggestedAction: `Re-cut the first ${seconds3} seconds of "${label(read)}": open on the product in use or the strongest claim. Keep the current version running beside the new one for a week and compare the hook rate.`,
    impactScore: impactOf(read),
    confidenceScore: confidence(read, base),
    urgencyScore: 0.6,
    evidence: evidenceOf(read, { hook: { rate: hook, baseline: round(base.value), baselineKind: base.kind, baselineSize: base.n } }),
    decision: fixDecision(read, [creativeBecause(`Hook rate ${pct(hook)} against ${pct(base.value)} (${baselineText(base)}).`, ['creative.hookRate', 'hook.baseline'])]),
  };
}

function bodyWeakDraft(read: CreativeReadModel, input: CreativeRulesInput, hookBase: Baseline, holdBase: Baseline): RecommendationDraft {
  const hold = read.video!.holdRate!;
  const drop = read.video!.largestDrop;
  const where = drop ? (drop.fromSeconds !== null && drop.toSeconds !== null ? `between ${seconds(drop.fromSeconds)} and ${seconds(drop.toSeconds)}` : `in the ${drop.stage.replace(/_/g, ' ').toLowerCase()} stretch`) : null;
  return {
    ...baseDraft(read, input),
    ruleId: 'creative_body_weak',
    category: 'VIDEO_RETENTION',
    severity: read.current.spendShare !== null && read.current.spendShare >= 0.3 ? 'HIGH' : 'MEDIUM',
    title: `${label(read)}: people start watching, then leave`,
    summary: `The opening works (${pct(read.video!.hookRate!)} hook rate), but only ${pct(hold)} of those viewers kept watching (${read.video!.holdLabel}), against ${pct(holdBase.value)} for ${baselineText(holdBase)}.${where ? ` Most of the loss is ${where}, as far as the platform's checkpoints show.` : ''}`,
    suggestedAction: `Tighten the middle of "${label(read)}"${where ? `, starting ${where}` : ''}: cut what repeats and bring the offer forward. Run the new cut beside this one and compare the hold rate.`,
    impactScore: impactOf(read),
    confidenceScore: confidence(read, holdBase),
    urgencyScore: 0.55,
    evidence: evidenceOf(read, {
      hold: { rate: hold, baseline: round(holdBase.value), baselineKind: holdBase.kind, baselineSize: holdBase.n },
      largestDrop: drop ? { stage: drop.stage, share: drop.rate, fromSeconds: drop.fromSeconds, toSeconds: drop.toSeconds } : null,
    }),
    decision: fixDecision(read, [creativeBecause(`Hook rate ${pct(read.video!.hookRate!)} is fine; hold rate ${pct(hold)} against ${pct(holdBase.value)}.`, ['creative.holdRate', 'hold.baseline'])]),
  };
}

function ctaWeakDraft(read: CreativeReadModel, input: CreativeRulesInput, clickBase: Baseline): RecommendationDraft {
  const click = read.current.ctr!;
  const video = read.media === 'VIDEO';
  return {
    ...baseDraft(read, input),
    ruleId: 'creative_cta_weak',
    category: 'AD_EFFICIENCY',
    severity: read.current.spendShare !== null && read.current.spendShare >= 0.3 ? 'HIGH' : 'MEDIUM',
    title: video ? `${label(read)}: viewers stay, but few click` : `${label(read)}: the image is not earning clicks`,
    summary: `${video ? `Viewers watch (hold rate ${pct(read.video!.holdRate!)}) but only` : 'Only'} ${pct(click)} of impressions click, against ${pct(clickBase.value)} for ${baselineText(clickBase)}.`,
    suggestedAction: video ? `Make the offer and the button clearer in the last seconds of "${label(read)}": say what to do and why now. Compare the click rate once the new cut has run a week.` : `Change the headline or call to action on "${label(read)}", or test a different image beside it for a week.`,
    impactScore: impactOf(read),
    confidenceScore: confidence(read, clickBase),
    urgencyScore: 0.5,
    evidence: evidenceOf(read, { click: { rate: click, baseline: round(clickBase.value), baselineKind: clickBase.kind, baselineSize: clickBase.n } }),
    decision: fixDecision(read, [creativeBecause(`Click rate ${pct(click)} against ${pct(clickBase.value)} (${baselineText(clickBase)}).`, ['creative.clickRate', 'click.baseline'])]),
  };
}

function fatigueDraft(read: CreativeReadModel, input: CreativeRulesInput): RecommendationDraft | null {
  const config = CREATIVE_RULES_CONFIG;
  const last3 = read.series.slice(-3);
  if (last3.length < 3 || last3.some((w) => w.impressions < MIN_IMPRESSIONS_FOR_RATES || w.frequency === null)) return null;
  const [a, b, c] = last3 as [CreativeWeek, CreativeWeek, CreativeWeek];
  const freqA = a.frequency!, freqB = b.frequency!, freqC = c.frequency!;
  if (!(freqB > freqA && freqC > freqB) || freqC < freqA * (1 + config.fatigueFrequencyRise)) return null;
  const fell = (pick: (w: CreativeWeek) => number | null) => {
    const first = pick(a), last = pick(c);
    return first !== null && last !== null && first > 0 && last <= first * (1 - config.fatigueRateDrop) ? { first, last } : null;
  };
  const click = fell((w) => w.ctr);
  const hook = read.media === 'VIDEO' ? fell((w) => w.hookRate) : null;
  const drop = click ?? hook;
  if (!drop) return null;
  const what = click ? 'click rate' : 'hook rate';
  return {
    ...baseDraft(read, input),
    ruleId: 'creative_fatigue',
    category: 'CREATIVE_FATIGUE',
    severity: read.current.spendShare !== null && read.current.spendShare >= 0.3 ? 'HIGH' : 'MEDIUM',
    title: `${label(read)} is wearing out`,
    summary: `Over three weeks the same people saw it more often (frequency ${freqA} → ${freqB} → ${freqC}) while its ${what} fell from ${pct(drop.first)} to ${pct(drop.last)}.`,
    suggestedAction: `Replace "${label(read)}" with a new creative and keep the old one running beside it for a week: this is the pattern of an audience that has seen it too many times.`,
    impactScore: impactOf(read),
    confidenceScore: confidence(read, null),
    urgencyScore: 0.7,
    evidence: evidenceOf(read, { fatigue: { weeks: last3.map((w) => ({ weekStart: w.weekStart, frequency: w.frequency, clickRate: w.ctr, hookRate: w.hookRate, impressions: w.impressions })) } }),
    decision: fixDecision(read, [creativeBecause(`Frequency rose ${freqA} → ${freqC} in three weeks while ${what} fell ${pct(drop.first)} → ${pct(drop.last)}.`, ['fatigue.weeks'])]),
  };
}

function concentrationDraft(read: CreativeReadModel, input: CreativeRulesInput): RecommendationDraft | null {
  const config = CREATIVE_RULES_CONFIG;
  if (read.current.spendShare === null || read.current.spendShare < config.concentrationShare) return null;
  if (read.ageDays === null || read.ageDays < config.concentrationMinAgeDays) return null;
  return {
    ...baseDraft(read, input),
    ruleId: 'creative_spend_concentration',
    category: 'CREATIVE_FATIGUE',
    severity: 'LOW',
    title: `One creative carries ${pct(read.current.spendShare)} of the ${read.provider === 'META' ? 'Meta' : read.provider === 'TIKTOK' ? 'TikTok' : 'Google'} spend`,
    summary: `${label(read)} took ${pct(read.current.spendShare)} of last week's creative spend and is ${read.ageDays} days old. If it wears out, almost all of the delivery goes with it.`,
    suggestedAction: `Put a second creative in the same ad set and let it run beside "${label(read)}" for a week, so there is a ready replacement when this one tires.`,
    impactScore: clamp01(0.2 + read.current.spendShare * 0.3),
    confidenceScore: 0.7,
    urgencyScore: 0.3,
    evidence: evidenceOf(read, {}),
    decision: fixDecision(read, [creativeBecause(`${pct(read.current.spendShare)} of the platform's creative spend sits on one ${read.ageDays}-day-old creative.`, ['creative.spendShare', 'creative.ageDays'])]),
  };
}

function winnerDraft(read: CreativeReadModel, input: CreativeRulesInput, stage: Stage): RecommendationDraft | null {
  const config = CREATIVE_RULES_CONFIG;
  if (read.current.creditedOrders === null || read.current.creditedOrders < config.minCreditedOrdersForScale) return null;
  const click = read.current.ctr;
  const video = read.media === 'VIDEO';
  const leading = video ? strong(read.video?.hookRate ?? null, stage.hook) && okay(read.video?.holdRate ?? null, stage.hold) && okay(click, stage.click) : strong(click, stage.click);
  if (!leading) return null;
  const blocked = input.stockBlocked?.get(read.creativeId);
  if (blocked === 'RUNS_OUT') return null;
  const stockUnknown = blocked === 'UNKNOWN';
  const base = (video ? stage.hook : stage.click)!;
  return {
    ...baseDraft(read, input, stockUnknown ? [{ code: 'STOCK_UNKNOWN', message: 'Stock or lead time for the product this creative sells is not known, so Metrico cannot say whether more orders can be filled.' }] : []),
    ruleId: 'creative_winner_scale',
    category: 'AD_EFFICIENCY',
    severity: 'LOW',
    title: `${label(read)} is beating its baseline at every step`,
    summary: `${video ? `Hook ${pct(read.video!.hookRate!)} (typical ${pct(stage.hook!.value)}), ` : ''}click rate ${pct(click!)} (typical ${pct((stage.click ?? base).value)}), and Metrico credits it with ${read.current.creditedOrders} orders last week.`,
    suggestedAction: `Give "${label(read)}" more room: move it into the campaign with the most headroom, or duplicate it into a new ad set. Check stock first${stockUnknown ? ' (it is not known for this product)' : ''}, and keep the current budget rules for the campaign.`,
    impactScore: clamp01(0.3 + (read.current.spendShare ?? 0) * 0.3),
    confidenceScore: confidence(read, base),
    urgencyScore: 0.35,
    evidence: evidenceOf(read, { creditedOrders: read.current.creditedOrders, baselineKind: base.kind, baselineSize: base.n }),
    decision: {
      action: 'SCALE',
      change: null,
      moneyAtStake: unknownMoney('What extra budget on this creative would return cannot be worked out before it runs; the campaign rules size any budget change.'),
      because: [creativeBecause(`Strong at every step against ${baselineText(base)}.`, ['creative.hookRate', 'creative.clickRate']), adsBecause(read)],
      blockedBy: [],
      reviewAfterDays: CREATIVE_RULES_CONFIG.reviewAfterDays,
    },
  };
}

export function creativeDrafts(input: CreativeRulesInput): RecommendationDraft[] {
  const out: RecommendationDraft[] = [];
  for (const read of input.reads) {
    if (read.evidence.level === 'LOW') continue;
    const stage = stageOf(read, input.reads);
    const hook = read.video?.hookRate ?? null;
    const hold = read.video?.holdRate ?? null;
    const click = read.current.ctr;
    const mine: RecommendationDraft[] = [];

    // Fatigue explains a falling click or hook rate, so a worn-out creative gets that one card and not a second about its funnel.
    const fatigue = fatigueDraft(read, input);
    if (fatigue) mine.push(fatigue);
    // The funnel chain: first failing stage only.
    else if (read.media === 'VIDEO') {
      if (weak(hook, stage.hook)) mine.push(hookWeakDraft(read, input, stage.hook!));
      else if (okay(hook, stage.hook) && weak(hold, stage.hold)) mine.push(bodyWeakDraft(read, input, stage.hook!, stage.hold!));
      else if (okay(hook, stage.hook) && okay(hold, stage.hold) && weak(click, stage.click)) mine.push(ctaWeakDraft(read, input, stage.click!));
    } else if (weak(click, stage.click)) {
      mine.push(ctaWeakDraft(read, input, stage.click!));
    }
    // Concentration is the quietest note: it never shows beside a more specific problem with the same creative.
    if (mine.length === 0) {
      const concentration = concentrationDraft(read, input);
      if (concentration) mine.push(concentration);
    }
    // A creative with a problem is never also a winner.
    if (mine.length === 0) {
      const winner = winnerDraft(read, input, stage);
      if (winner) mine.push(winner);
    }
    out.push(...mine);
  }
  return out;
}
