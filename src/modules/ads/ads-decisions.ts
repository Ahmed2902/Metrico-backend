/**
 * Ad decisions a media buyer would make (AHM-251, project 12): cut what loses money, scale what has headroom, stop spend
 * that buys nothing, and say plainly when costs or product links are missing. Pure: it reads numbers it is given.
 *
 * Money is judged against break-even ROAS from the merchant's real costs (AHM-249) using what the Metrico pixel credits to
 * the campaign, not the platform's own ROAS. A decision is only made when both of the last two full weeks agree, the
 * campaign has enough delivery, and nothing was edited in the last few days. An Unknown input is Unknown in the amount.
 */
import { changeOf, moneyRange, unknownMoney, type DecisionBecause, type DecisionDraft, type RecommendationDraft, type RecommendationLimitation } from '../intelligence/index.js';
import type { BreakEven } from '../business-performance/index.js';
import type { LtvAdjusted } from '../customers/index.js';
import type { AdsProvider } from './ads-labels.js';
import { ADS_DECISION_CONFIG, type AdsDecisionConfig } from './ads-decision.config.js';
import type { AttributedTrust } from './break-even.service.js';

const RULE_VERSION = '1';
const DAY_MS = 86_400_000;
const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const PROVIDER_LABEL: Record<AdsProvider, string> = { META: 'Meta', TIKTOK: 'TikTok', GOOGLE_ADS: 'Google Ads' };

export interface AdsWeek {
  from: string;
  to: string;
  spend: number;
  impressions: number;
  /** Link clicks the platform reports. Null when it does not say. */
  clicks?: number | null;
  providerRoas: number | null;
  providerConversions: number | null;
  attributed: AttributedTrust;
}

export interface CampaignDecisionInput {
  id: string;
  providerEntityId: string;
  name: string;
  provider: AdsProvider;
  /** The ad account's currency. Decisions are only made when it is the store currency. */
  currency: string;
  storeCurrency: string;
  budget: { amount: number | null; mode: string | null };
  /** When the platform last reported a change to the campaign. Null when the platform does not say. */
  lastEditedAt: Date | null;
  current: AdsWeek;
  previous: AdsWeek;
  /** Break-even worked on the current week. */
  breakEven: BreakEven;
  /** This campaign's share of all ad spend in the current week. */
  spendShare: number | null;
  /**
   * What the customers it won do after the first order (AHM-261). A second line beside break-even: it adds a reason to a CUT or
   * SCALE and never changes a threshold, a number or whether a rule fires. Absent or not READY means nothing is said.
   */
  ltv?: LtvAdjusted | null;
}

export interface DecisionWindow {
  now: Date;
  currentStart: Date;
  currentEnd: Date;
  previousStart: Date;
  previousEnd: Date;
}

type Draft = RecommendationDraft & { decision: DecisionDraft };

const isDailyBudget = (budget: CampaignDecisionInput['budget']) => budget.amount !== null && budget.amount > 0 && /DAILY/i.test(budget.mode ?? 'DAILY');

/** The two-week run of results every rule needs, or null when this campaign cannot be judged yet. */
function readyToJudge(input: CampaignDecisionInput, window: DecisionWindow, config: AdsDecisionConfig): boolean {
  if (input.currency !== input.storeCurrency) return false;
  if (input.current.spend <= 0 || input.previous.spend <= 0) return false; // not two weeks of delivery yet
  if (input.current.impressions < config.minImpressions) return false;
  if (input.lastEditedAt && window.now.getTime() - input.lastEditedAt.getTime() < config.minDaysSinceEdit * DAY_MS) return false;
  return true;
}

function limitations(input: CampaignDecisionInput, config: AdsDecisionConfig): RecommendationLimitation[] {
  const out: RecommendationLimitation[] = [];
  const gap = input.current.attributed.roasGap;
  if (gap !== null && Math.abs(gap) > config.providerGapLowersConfidence) {
    out.push({ code: 'PROVIDER_ROAS_GAP', message: `The platform reports ${Math.round(Math.abs(gap) * 100)}% ${gap > 0 ? 'more' : 'less'} return than Metrico can credit from its own pixel. This decision uses Metrico's number.` });
  }
  const attributed = input.current.attributed;
  const returned = attributed.returnedOrders ?? 0;
  const counted = attributed.orders ?? 0;
  if (returned > 0 && returned / (returned + counted) >= config.returnedOrdersMaterialShare) {
    out.push({ code: 'COURIER_RETURNS_EXCLUDED', message: `${returned} of the ${returned + counted} orders credited to this campaign were brought back by the courier (refused, or returned after delivery). They are not counted as sales in its return.` });
  }
  if (attributed.stillMovingShare !== null && attributed.stillMovingShare !== undefined && attributed.stillMovingShare >= config.stillMovingLowersConfidence) {
    out.push({ code: 'COURIER_OUTCOME_NOT_FINAL', message: `${Math.round(attributed.stillMovingShare * 100)}% of the counted orders are still with the courier, so some may yet be refused or returned. The return is likely a little high.` });
  }
  if (input.breakEven.state === 'PARTIAL') out.push({ code: 'BREAK_EVEN_PARTIAL', message: input.breakEven.missing.map((m) => m.message).join(' ') || 'Break-even uses only part of the linked products or costs.' });
  return out;
}

function baseDraft(input: CampaignDecisionInput, window: DecisionWindow, config: AdsDecisionConfig) {
  const lims = limitations(input, config);
  const confidence = Math.max(0.4, 0.8 - (lims.some((l) => l.code === 'PROVIDER_ROAS_GAP') ? 0.15 : 0) - (input.breakEven.state === 'PARTIAL' ? 0.1 : 0) - (lims.some((l) => l.code === 'COURIER_OUTCOME_NOT_FINAL') ? 0.1 : 0));
  return {
    ruleVersion: RULE_VERSION,
    category: 'PAID_MEDIA_EFFICIENCY' as const,
    entityType: 'CAMPAIGN' as const,
    entityId: input.id,
    externalEntityId: input.providerEntityId,
    entityName: input.name,
    attributionPrecision: 'FIRST_PARTY_OBSERVED' as const,
    evidenceQuality: input.current.impressions >= 10_000 && lims.length === 0 ? ('HIGH' as const) : ('MEDIUM' as const),
    confidenceScore: confidence,
    limitations: lims,
    observationStart: window.currentStart,
    observationEnd: window.currentEnd,
    comparisonStart: window.previousStart,
    comparisonEnd: window.previousEnd,
  };
}

const money = (value: number, currency: string) => `${Math.round(value).toLocaleString('en-US')} ${currency}`;

function evidenceFor(input: CampaignDecisionInput, extra: Record<string, unknown> = {}) {
  const week = (w: AdsWeek) => ({
    spend: round(w.spend),
    impressions: w.impressions,
    creditedOrders: w.attributed.orders,
    creditedRoas: w.attributed.roas,
    orderValueRoas: w.attributed.orderValueRoas,
    providerRoas: w.providerRoas,
  });
  return {
    source: 'METRICO_FIRST_PARTY',
    currency: input.storeCurrency,
    current: week(input.current),
    comparison: week(input.previous),
    breakEven: { breakEvenRoas: input.breakEven.roas, breakEvenCpa: input.breakEven.cpa, contributionRatio: input.breakEven.marginRatio, coveredSpendShare: input.breakEven.coveredSpendShare },
    ...(input.budget.amount !== null ? { budgetAmount: input.budget.amount } : {}),
    ...extra,
  };
}

const becauseAds = (text: string): DecisionBecause => ({ domain: 'ADS', summary: text, evidenceKeys: ['current.creditedRoas', 'comparison.creditedRoas', 'current.spend', 'current.creditedOrders'] });
/** The LTV line as a reason, only when customer data is captured and the sample is large enough. Never the headline. */
export function becauseCustomers(input: CampaignDecisionInput): DecisionBecause[] {
  const ltv = input.ltv;
  if (!ltv || ltv.state !== 'READY' || ltv.repeatRate === null || ltv.horizonDays === null) return [];
  const rate = `${Math.round(ltv.repeatRate * 100)}% of its customers ordered again within ${ltv.horizonDays} days`;
  const versus = ltv.repeatRateVsStore !== null ? ` (${ltv.repeatRateVsStore >= 0 ? '' : '−'}${Math.round(Math.abs(ltv.repeatRateVsStore) * 100)}% ${ltv.repeatRateVsStore >= 0 ? 'more' : 'fewer'} than the store average)` : '';
  const payback = ltv.paybackState === 'WITHIN_HORIZON' && ltv.paybackDays !== null ? `, paying back its cost per customer in about ${ltv.paybackDays} days` : ltv.paybackState === 'BEYOND_HORIZON' ? `, not yet paying back its cost per customer within ${ltv.horizonDays} days` : '';
  return [{ domain: 'CUSTOMERS', summary: `First-order break-even stays the headline. Beside it: ${rate}${versus}${payback}. Observed over ${ltv.customers} customers, not a forecast.`, evidenceKeys: ['ltv.repeatRate', 'ltv.repeatRateVsStore', 'ltv.paybackDays'] }];
}
const becauseMargin = (input: CampaignDecisionInput): DecisionBecause => ({
  domain: 'MARGIN',
  summary: `After product cost, shipping, fees and returns, these products keep ${Math.round((input.breakEven.marginRatio ?? 0) * 100)}% of revenue, so the ads must return at least ${input.breakEven.roas ?? 'more than the margin allows'} to break even.`,
  evidenceKeys: ['breakEven.breakEvenRoas', 'breakEven.contributionRatio', 'breakEven.coveredSpendShare'],
});

/** How much to take off the budget: the shortfall against break-even, rounded to 5%, between the minimum and maximum cut. */
export function cutShare(shortfall: number, config: AdsDecisionConfig = ADS_DECISION_CONFIG): number {
  const stepped = Math.round(shortfall * 20) / 20;
  return Math.min(config.maxCutShare, Math.max(config.minCutShare, stepped));
}

function budgetChange(input: CampaignDecisionInput, share: number) {
  const daily = isDailyBudget(input.budget);
  const from = daily ? input.budget.amount! : round(input.current.spend, 0);
  const to = Math.round(from * (1 - share));
  return changeOf({ metric: daily ? 'Daily budget' : 'Spend over 7 days', from, to, unit: 'CURRENCY', currency: input.storeCurrency });
}

/** Rule: the campaign returns less than break-even in both of the last two weeks. */
export function belowBreakEvenDraft(input: CampaignDecisionInput, window: DecisionWindow, config: AdsDecisionConfig = ADS_DECISION_CONFIG): Draft | null {
  if (!readyToJudge(input, window, config)) return null;
  const be = input.breakEven;
  if (be.state !== 'KNOWN') return null;
  const cur = input.current.attributed;
  const prev = input.previous.attributed;
  if (cur.state !== 'KNOWN' || prev.state !== 'KNOWN' || cur.roas === null || prev.roas === null) return null;
  if (be.cpa !== null && input.current.spend < be.cpa * config.spendMultipleOfBreakEvenCpa) return null;
  const marginRatio = be.marginRatio;
  if (marginRatio === null) return null;

  // Products that cannot pay for ads at any ROAS: pause, with the whole loss as the saving.
  if (be.neverBreaksEven) {
    const loss = input.current.spend - cur.roas * input.current.spend * marginRatio;
    const lossPrev = input.previous.spend - prev.roas * input.previous.spend * marginRatio;
    if (loss <= 0) return null;
    const [low, high] = [Math.min(loss, lossPrev), Math.max(loss, lossPrev)];
    return {
      ...baseDraft(input, window, config),
      ruleId: 'ads_below_break_even',
      severity: 'CRITICAL',
      title: `${input.name} sells products that cannot pay for ads`,
      summary: `After product cost, shipping, fees and returns, the products behind ${input.name} leave no margin, so every ${input.storeCurrency} spent on it loses money. It spent ${money(input.current.spend, input.storeCurrency)} in the last 7 days.`,
      suggestedAction: `Pause "${input.name}" until the price or product cost changes. It is losing about ${money(loss, input.storeCurrency)} a week.`,
      impactScore: 1,
      urgencyScore: 0.9,
      evidence: evidenceFor(input),
      decision: {
        action: 'CUT',
        change: budgetChange(input, 1),
        moneyAtStake: moneyRange({ low, expected: loss, high, currency: input.storeCurrency, horizonDays: 7, basis: 'Spend minus the margin on the revenue Metrico credited, over 7 days, at the current pace; the range is the better and worse of the last two weeks.' }),
        because: [becauseMargin(input), becauseAds(`${PROVIDER_LABEL[input.provider]} spend of ${money(input.current.spend, input.storeCurrency)} returned ${round(cur.roas)} in credited revenue per ${input.storeCurrency} spent.`), ...becauseCustomers(input)],
        reviewAfterDays: config.reviewAfterDays,
      },
    };
  }

  const breakEvenRoas = be.roas;
  if (breakEvenRoas === null) return null;
  const limit = breakEvenRoas * (1 - config.belowBreakEvenTolerance);
  if (cur.roas > limit || prev.roas > limit) return null;
  const shortfall = 1 - cur.roas / breakEvenRoas;
  const share = cutShare(shortfall, config);
  const lossOf = (week: AdsWeek, roas: number) => week.spend * (1 - roas / breakEvenRoas);
  const current = lossOf(input.current, cur.roas);
  const previous = lossOf(input.previous, prev.roas);
  if (current <= 0) return null;
  const [low, high] = [Math.min(current, previous), Math.max(current, previous)].map((v) => v * share) as [number, number];
  const change = budgetChange(input, share);
  const target = change.metric === 'Daily budget' ? `daily budget on "${input.name}" from ${change.from} to ${change.to} ${input.storeCurrency}` : `spend on "${input.name}" by ${Math.round(share * 100)}%`;
  return {
    ...baseDraft(input, window, config),
    ruleId: 'ads_below_break_even',
    severity: shortfall >= 0.4 ? 'HIGH' : 'MEDIUM',
    title: `${input.name} is spending more than it earns`,
    summary: `${input.name} returned ${round(cur.roas)} in credited revenue per ${input.storeCurrency} spent in the last 7 days and ${round(prev.roas)} the week before. It needs ${breakEvenRoas} to break even after product cost, shipping, fees and returns, so it lost about ${money(current, input.storeCurrency)} last week.`,
    suggestedAction: `Lower the ${target} (down ${Math.round(share * 100)}%). That removes about ${money(current * share, input.storeCurrency)} of weekly loss. Check again in ${config.reviewAfterDays} days.`,
    impactScore: clamp01(shortfall),
    urgencyScore: shortfall >= 0.4 ? 0.8 : 0.6,
    evidence: evidenceFor(input, { shortfall: round(shortfall, 4), cutShare: share }),
    decision: {
      action: 'CUT',
      change,
      moneyAtStake: moneyRange({ low, expected: current * share, high, currency: input.storeCurrency, horizonDays: 7, basis: `Weekly loss at the current pace (spend minus the margin on credited revenue), times the ${Math.round(share * 100)}% cut; the range is the better and worse of the last two weeks.` }),
      because: [becauseAds(`Credited ROAS was ${cur.roas} and ${prev.roas} in the last two weeks, against break-even ${breakEvenRoas}.`), becauseMargin(input), ...becauseCustomers(input)],
      reviewAfterDays: config.reviewAfterDays,
    },
  };
}

/** Rule: the campaign returns well above break-even, steadily, with enough orders behind it. */
export function headroomDraft(input: CampaignDecisionInput, window: DecisionWindow, config: AdsDecisionConfig = ADS_DECISION_CONFIG): Draft | null {
  if (!readyToJudge(input, window, config)) return null;
  const be = input.breakEven;
  if (be.state !== 'KNOWN' || be.roas === null || be.marginRatio === null || be.neverBreaksEven) return null;
  const cur = input.current.attributed;
  const prev = input.previous.attributed;
  if (cur.state !== 'KNOWN' || prev.state !== 'KNOWN' || cur.roas === null || prev.roas === null || cur.orders === null) return null;
  if (cur.orders < config.minCreditedOrdersForScale) return null;
  if (be.cpa !== null && input.current.spend < be.cpa * config.spendMultipleOfBreakEvenCpa) return null;
  const floor = be.roas * (1 + config.headroomThreshold);
  if (cur.roas < floor || prev.roas < floor) return null;
  if (cur.roas < prev.roas * config.stableRoasFloor) return null; // falling, not steady

  const headroom = cur.roas / be.roas - 1;
  const raise = Math.min(config.maxRaiseShare, Math.max(0.05, Math.floor((headroom / 2) * 20) / 20));
  const gain = (week: AdsWeek, roas: number) => week.spend * raise * (roas / be.roas! - 1);
  const expected = gain(input.current, cur.roas);
  const [low, high] = [Math.min(expected, gain(input.previous, prev.roas)), Math.max(expected, gain(input.previous, prev.roas))];
  const change = budgetChange(input, -raise);
  const target = change.metric === 'Daily budget' ? `daily budget on "${input.name}" from ${change.from} to ${change.to} ${input.storeCurrency}` : `spend on "${input.name}" by ${Math.round(raise * 100)}%`;
  return {
    ...baseDraft(input, window, config),
    ruleId: 'ads_headroom_above_break_even',
    severity: 'LOW',
    title: `${input.name} has room to grow`,
    summary: `${input.name} returned ${cur.roas} per ${input.storeCurrency} spent in the last 7 days and ${prev.roas} the week before, against a break-even of ${be.roas}. That is ${Math.round(headroom * 100)}% above break-even, steady across both weeks, from ${cur.orders} credited orders.`,
    suggestedAction: `Raise the ${target} (up ${Math.round(raise * 100)}%) and check the result in ${config.reviewAfterDays} days. Make sure the linked products have enough stock for the extra orders.`,
    impactScore: clamp01(headroom / 1.5),
    urgencyScore: 0.3,
    evidence: evidenceFor(input, { headroom: round(headroom, 4), raiseShare: raise }),
    decision: {
      action: 'SCALE',
      change,
      moneyAtStake: moneyRange({ low: Math.max(0, low), expected: Math.max(0, expected), high: Math.max(0, high), currency: input.storeCurrency, horizonDays: 7, basis: 'Extra weekly contribution if the return holds as spend rises. It usually falls as spend grows, so plan on the low figure.' }),
      because: [becauseAds(`Credited ROAS was ${cur.roas} and ${prev.roas} in the last two weeks, against break-even ${be.roas}.`), becauseMargin(input), ...becauseCustomers(input)],
      reviewAfterDays: config.reviewAfterDays,
    },
  };
}

/** Rule: real spend and nothing credited, in two weeks running. */
export function spendWithoutPurchasesDraft(input: CampaignDecisionInput, window: DecisionWindow, config: AdsDecisionConfig = ADS_DECISION_CONFIG): Draft | null {
  if (!readyToJudge(input, window, config)) return null;
  const cur = input.current.attributed;
  const prev = input.previous.attributed;
  if (cur.state !== 'KNOWN' || prev.state !== 'KNOWN' || cur.orders !== 0 || prev.orders !== 0) return null;
  if ((input.current.providerConversions ?? 0) > 0 || (input.previous.providerConversions ?? 0) > 0) return null;
  const cpa = input.breakEven.cpa;
  if (cpa === null) return null; // without a break-even cost per order there is no honest "enough spend"
  if (input.current.spend < cpa * config.spendMultipleOfBreakEvenCpa) return null;
  const [low, high] = [Math.min(input.current.spend, input.previous.spend), Math.max(input.current.spend, input.previous.spend)];
  return {
    ...baseDraft(input, window, config),
    ruleId: 'ads_spend_without_purchases',
    severity: 'HIGH',
    title: `${input.name} spent money and got no orders`,
    summary: `${input.name} spent ${money(input.current.spend, input.storeCurrency)} in the last 7 days and ${money(input.previous.spend, input.storeCurrency)} the week before. Neither the platform nor Metrico's pixel credits it with a purchase. One order is worth up to ${money(cpa, input.storeCurrency)} in ads before it loses money.`,
    suggestedAction: `Pause "${input.name}" and put the ${money(input.current.spend, input.storeCurrency)} a week into a campaign that is converting. Check the tracking first if you expected sales from it.`,
    impactScore: 0.8,
    urgencyScore: 0.85,
    evidence: evidenceFor(input),
    decision: {
      action: 'CUT',
      change: budgetChange(input, 1),
      moneyAtStake: moneyRange({ low, expected: input.current.spend, high, currency: input.storeCurrency, horizonDays: 7, basis: 'The week’s spend, which brought no credited order; the range is the smaller and larger of the last two weeks.' }),
      because: [becauseAds(`Two weeks in a row with ${money(input.current.spend, input.storeCurrency)} and ${money(input.previous.spend, input.storeCurrency)} spent and no credited order.`)],
      reviewAfterDays: config.reviewAfterDays,
    },
  };
}

const COST_CODES = new Set(['PRODUCT_COST_MISSING', 'VARIABLE_COSTS_MISSING', 'NO_REVENUE', 'NO_SALES']);
const LINK_CODES = new Set(['NO_MAPPED_PRODUCTS', 'UNMAPPED_SPEND']);

/** Rule: a campaign that matters cannot be judged because costs, sales or product links are missing. */
export function fillInputsDraft(input: CampaignDecisionInput, window: DecisionWindow, config: AdsDecisionConfig = ADS_DECISION_CONFIG): Draft | null {
  if (input.currency !== input.storeCurrency) return null;
  if (input.current.spend <= 0 || input.current.impressions < config.minImpressions) return null;
  if (input.spendShare === null || input.spendShare < config.materialSpendShare) return null;
  const be = input.breakEven;
  if (be.state !== 'UNKNOWN') return null;
  const costMissing = be.missing.filter((m) => COST_CODES.has(m.code));
  const linkMissing = be.missing.filter((m) => LINK_CODES.has(m.code));
  const missing = costMissing.length > 0 ? costMissing : linkMissing;
  if (missing.length === 0) return null;
  const isCost = costMissing.length > 0;
  const what = isCost ? 'costs' : 'product links';
  return {
    ...baseDraft(input, window, config),
    ruleId: isCost ? 'ads_fill_costs_to_unlock' : 'ads_link_products_to_unlock',
    severity: 'MEDIUM',
    title: `${input.name} can't be judged until ${isCost ? 'your costs are filled in' : 'its products are linked'}`,
    summary: `${input.name} spent ${money(input.current.spend, input.storeCurrency)} in the last 7 days (${Math.round((input.spendShare ?? 0) * 100)}% of your ad spend), but Metrico can't tell whether that pays for itself. ${missing.map((m) => m.message).join(' ')}`,
    suggestedAction: isCost ? `Fill in the missing ${what} for the products behind "${input.name}". Metrico can then tell you whether to cut it or scale it.` : `Confirm which products "${input.name}" sells. Metrico can then tell you whether to cut it or scale it.`,
    impactScore: clamp01((input.spendShare ?? 0) * 2),
    urgencyScore: 0.4,
    evidenceQuality: 'MEDIUM',
    confidenceScore: 0.9,
    evidence: evidenceFor(input),
    decision: {
      action: 'FILL_COSTS',
      moneyAtStake: unknownMoney(`${money(input.current.spend, input.storeCurrency)} a week cannot be judged until the missing ${what} are filled in.`),
      because: [{ domain: 'MARGIN', summary: missing.map((m) => m.message).join(' '), evidenceKeys: ['breakEven.coveredSpendShare'] }],
      blockedBy: missing.map((m) => ({ code: m.code, message: m.message })),
      reviewAfterDays: config.reviewAfterDays,
    },
  };
}

/** Every decision that applies to one campaign. */
export function adsDecisionDrafts(input: CampaignDecisionInput, window: DecisionWindow, config: AdsDecisionConfig = ADS_DECISION_CONFIG): RecommendationDraft[] {
  // A campaign with no orders at all is told so once, plainly. It is not also described as "below break-even".
  const noPurchases = spendWithoutPurchasesDraft(input, window, config);
  const rules = noPurchases ? [headroomDraft, fillInputsDraft] : [belowBreakEvenDraft, headroomDraft, fillInputsDraft];
  return [...rules.flatMap((rule) => {
    const draft = rule(input, window, config);
    return draft ? [draft] : [];
  }), ...(noPurchases ? [noPurchases] : [])];
}
