/**
 * Guardrails (AHM-292): the merchant's hard limits, checked against real numbers. Pure: no database, no clock.
 * Advice only. A guardrail never acts on any platform. An unset limit does nothing. A limit whose number cannot be known is
 * Unknown, never "fine". Refusal rate needs a courier; without one it says so and does not run.
 */
export type GuardrailKey =
  | 'MAX_DAILY_AD_SPEND'
  | 'MAX_DAILY_AD_SPEND_META'
  | 'MAX_DAILY_AD_SPEND_TIKTOK'
  | 'MAX_DAILY_AD_SPEND_GOOGLE'
  | 'MAX_CAMPAIGN_SPEND_SHARE'
  | 'MIN_CONTRIBUTION_MARGIN'
  | 'MAX_REFUSAL_RATE'
  | 'MIN_CASH_POSITION';
export type GuardrailState = 'CROSSED' | 'OK' | 'NOT_SET' | 'NEEDS_COURIER' | 'UNKNOWN';

export interface GuardrailLimits {
  maxDailyAdSpend: number | null;
  minContributionMarginPercent: number | null;
  maxRefusalRatePercent: number | null;
  /** Most to spend in a day on one channel. */
  maxDailyAdSpendMeta: number | null;
  maxDailyAdSpendTiktok: number | null;
  maxDailyAdSpendGoogle: number | null;
  /** Largest share of the ad spend one campaign may take. */
  maxCampaignSpendSharePercent: number | null;
  /** Least cash the business may keep over the window (see `cashPosition`). */
  minCashPosition: number | null;
}
export type GuardrailChannel = 'META' | 'TIKTOK' | 'GOOGLE_ADS';
/** The channel limits: which channel each belongs to and what a merchant calls it. */
export const CHANNEL_LIMITS = [
  { channel: 'META', key: 'MAX_DAILY_AD_SPEND_META', limit: 'maxDailyAdSpendMeta', label: 'Meta' },
  { channel: 'TIKTOK', key: 'MAX_DAILY_AD_SPEND_TIKTOK', limit: 'maxDailyAdSpendTiktok', label: 'TikTok' },
  { channel: 'GOOGLE_ADS', key: 'MAX_DAILY_AD_SPEND_GOOGLE', limit: 'maxDailyAdSpendGoogle', label: 'Google Ads' },
] as const satisfies ReadonlyArray<{ channel: GuardrailChannel; key: GuardrailKey; limit: keyof GuardrailLimits; label: string }>;
export const NO_LIMITS: GuardrailLimits = {
  maxDailyAdSpend: null,
  minContributionMarginPercent: null,
  maxRefusalRatePercent: null,
  maxDailyAdSpendMeta: null,
  maxDailyAdSpendTiktok: null,
  maxDailyAdSpendGoogle: null,
  maxCampaignSpendSharePercent: null,
  minCashPosition: null,
};

export interface GuardrailDay {
  date: string;
  /** Total ad spend that day in the store currency, or null when it is not fully known. */
  adSpend: number | null;
  /** The same per channel. A channel that is absent or null is not known that day. */
  byChannel?: Partial<Record<GuardrailChannel, number | null>>;
}

export interface GuardrailInput {
  limits: GuardrailLimits;
  /** Completed days of the window (not today). */
  days: GuardrailDay[];
  /** Contribution after ads and net revenue over the window; null amount when not fully known. */
  contribution: { amount: number | null; netRevenue: number } | null;
  courierConnected: boolean;
  /** Share of final orders that came back without being delivered, 0..1. Null when no order is final yet. */
  refusalRate: { value: number | null; of: number } | null;
  /** The campaign that took the most ad spend, and all campaign spend. Null when it is not fully known. */
  topCampaign?: { name: string; spend: number; totalSpend: number } | null;
  /**
   * Cash that came in over the window (cash on delivery the courier collected plus card payouts, both after fees) and the
   * fixed costs due in it. Null amounts are not fully known.
   */
  cash?: { received: number | null; fixedCosts: number | null } | null;
}

export interface Guardrail {
  key: GuardrailKey;
  title: string;
  state: GuardrailState;
  /** The limit as the merchant set it (money in store currency, or a percent). */
  limit: number | null;
  /** The number measured against the limit, in the same unit. */
  actual: number | null;
  /** Money lost or overspent because of the crossing. Null when it cannot be worked out. */
  amountAtStake: number | null;
  daysOver?: number;
  message: string;
}

export interface Guardrails {
  items: Guardrail[];
  /** Crossed ones first, so they rank above ordinary findings. */
  crossed: Guardrail[];
  anySet: boolean;
}

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

type DailyLimit = { key: GuardrailKey; title: string; limit: number | null; subject: string; notSet: string };

function dailySpend(days: Array<{ adSpend: number | null }>, { key, title, limit, subject, notSet }: DailyLimit): Guardrail {
  const base = { key, title, limit, amountAtStake: null, actual: null };
  if (limit === null) return { ...base, state: 'NOT_SET', message: notSet };
  const known = days.flatMap((d) => (d.adSpend === null ? [] : [d.adSpend]));
  if (known.length === 0) return { ...base, state: 'UNKNOWN', message: `${subject} by day is not known for this range yet.` };
  const over = known.filter((spend) => spend > limit);
  const peak = Math.max(...known);
  if (over.length === 0) return { ...base, state: 'OK', actual: round(peak), message: `The highest day was ${round(peak)}, within the limit of ${limit}.` };
  const excess = over.reduce((sum, spend) => sum + (spend - limit), 0);
  return { ...base, state: 'CROSSED', actual: round(peak), amountAtStake: round(excess), daysOver: over.length, message: `${subject} went over ${limit} on ${over.length} day${over.length === 1 ? '' : 's'}; the highest was ${round(peak)}.` };
}

const totalSpend = (input: GuardrailInput) =>
  dailySpend(input.days, { key: 'MAX_DAILY_AD_SPEND', title: 'Maximum daily ad spend', limit: input.limits.maxDailyAdSpend, subject: 'Ad spend', notSet: 'No daily ad spend limit is set.' });

const channelSpend = (input: GuardrailInput) =>
  CHANNEL_LIMITS.map((c) =>
    dailySpend(
      input.days.map((d) => ({ adSpend: d.byChannel?.[c.channel] ?? null })),
      { key: c.key, title: `Maximum daily ad spend on ${c.label}`, limit: input.limits[c.limit], subject: `${c.label} ad spend`, notSet: `No daily limit is set for ${c.label}.` },
    ),
  );

function campaignShare(input: GuardrailInput): Guardrail {
  const limit = input.limits.maxCampaignSpendSharePercent;
  const base = { key: 'MAX_CAMPAIGN_SPEND_SHARE' as const, title: 'Largest share of ad spend on one campaign', limit, amountAtStake: null, actual: null };
  if (limit === null) return { ...base, state: 'NOT_SET', message: 'No limit is set for one campaign’s share of ad spend.' };
  const top = input.topCampaign;
  if (!top || top.totalSpend <= 0) return { ...base, state: 'UNKNOWN', message: 'Spend by campaign is not known for this range, so no share is worked out.' };
  const actual = round((top.spend / top.totalSpend) * 100);
  if (actual <= limit) return { ...base, state: 'OK', actual, message: `${top.name} took the most, ${actual}% of ad spend, within the limit of ${limit}%.` };
  return { ...base, state: 'CROSSED', actual, amountAtStake: round(top.spend - (limit / 100) * top.totalSpend), message: `${top.name} took ${actual}% of ad spend, above the limit of ${limit}%.` };
}

/** Money in over the window less the fixed costs due in it. Not a bank balance: Metrico does not read one. */
function cashPosition(input: GuardrailInput): Guardrail {
  const limit = input.limits.minCashPosition;
  const base = { key: 'MIN_CASH_POSITION' as const, title: 'Minimum cash position', limit, amountAtStake: null, actual: null };
  if (limit === null) return { ...base, state: 'NOT_SET', message: 'No minimum cash position is set.' };
  if (!input.courierConnected) return { ...base, state: 'NEEDS_COURIER', message: 'Connect a courier to use this limit.' };
  if (!input.cash || input.cash.received === null || input.cash.fixedCosts === null) {
    return { ...base, state: 'UNKNOWN', message: 'Some cash collected, fees or fixed costs are missing for this range, so the cash position is not known.' };
  }
  const actual = round(input.cash.received - input.cash.fixedCosts);
  const how = 'cash collected and card payouts after fees, less fixed costs';
  if (actual >= limit) return { ...base, state: 'OK', actual, message: `The cash position is ${actual} (${how}), at or above the minimum of ${limit}.` };
  return { ...base, state: 'CROSSED', actual, amountAtStake: round(limit - actual), message: `The cash position is ${actual} (${how}), below the minimum of ${limit}.` };
}

function margin(input: GuardrailInput): Guardrail {
  const limit = input.limits.minContributionMarginPercent;
  const base = { key: 'MIN_CONTRIBUTION_MARGIN' as const, title: 'Minimum contribution margin', limit, amountAtStake: null, actual: null };
  if (limit === null) return { ...base, state: 'NOT_SET', message: 'No minimum margin is set.' };
  const c = input.contribution;
  if (!c || c.amount === null || c.netRevenue <= 0) return { ...base, state: 'UNKNOWN', message: 'The margin is not fully known for this range, so it is not checked against the limit.' };
  const actual = round((c.amount / c.netRevenue) * 100);
  if (actual >= limit) return { ...base, state: 'OK', actual, message: `Contribution after ads is ${actual}% of revenue, above the minimum of ${limit}%.` };
  return { ...base, state: 'CROSSED', actual, amountAtStake: round((limit / 100) * c.netRevenue - c.amount), message: `Contribution after ads is ${actual}% of revenue, below the minimum of ${limit}%.` };
}

function refusal(input: GuardrailInput): Guardrail {
  const limit = input.limits.maxRefusalRatePercent;
  const base = { key: 'MAX_REFUSAL_RATE' as const, title: 'Maximum refusal rate', limit, amountAtStake: null, actual: null };
  if (limit === null) return { ...base, state: 'NOT_SET', message: 'No refusal rate limit is set.' };
  if (!input.courierConnected) return { ...base, state: 'NEEDS_COURIER', message: 'Connect a courier to use this limit.' };
  const r = input.refusalRate;
  if (!r || r.value === null) return { ...base, state: 'UNKNOWN', message: 'No order has a final courier outcome yet, so the refusal rate is not known.' };
  const actual = round(r.value * 100);
  if (actual <= limit) return { ...base, state: 'OK', actual, message: `${actual}% of final orders came back, within the limit of ${limit}%.` };
  return { ...base, state: 'CROSSED', actual, message: `${actual}% of final orders came back undelivered, above the limit of ${limit}%.` };
}

export function evaluateGuardrails(input: GuardrailInput): Guardrails {
  const items = [totalSpend(input), ...channelSpend(input), campaignShare(input), margin(input), refusal(input), cashPosition(input)];
  const order: Record<GuardrailState, number> = { CROSSED: 0, UNKNOWN: 1, NEEDS_COURIER: 2, OK: 3, NOT_SET: 4 };
  const sorted = [...items].sort((a, b) => order[a.state] - order[b.state]);
  return { items: sorted, crossed: sorted.filter((g) => g.state === 'CROSSED'), anySet: items.some((g) => g.state !== 'NOT_SET') };
}
