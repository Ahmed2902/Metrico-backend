/**
 * Guardrails (AHM-292): the merchant's hard limits, checked against real numbers. Pure: no database, no clock.
 * Advice only. A guardrail never acts on any platform. An unset limit does nothing. A limit whose number cannot be known is
 * Unknown, never "fine". Refusal rate needs a courier; without one it says so and does not run.
 */
export type GuardrailKey = 'MAX_DAILY_AD_SPEND' | 'MIN_CONTRIBUTION_MARGIN' | 'MAX_REFUSAL_RATE';
export type GuardrailState = 'CROSSED' | 'OK' | 'NOT_SET' | 'NEEDS_COURIER' | 'UNKNOWN';

export interface GuardrailLimits {
  maxDailyAdSpend: number | null;
  minContributionMarginPercent: number | null;
  maxRefusalRatePercent: number | null;
}

export interface GuardrailDay {
  date: string;
  /** Total ad spend that day in the store currency, or null when it is not fully known. */
  adSpend: number | null;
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

function dailySpend(input: GuardrailInput): Guardrail {
  const limit = input.limits.maxDailyAdSpend;
  const base = { key: 'MAX_DAILY_AD_SPEND' as const, title: 'Maximum daily ad spend', limit, amountAtStake: null, actual: null };
  if (limit === null) return { ...base, state: 'NOT_SET', message: 'No daily ad spend limit is set.' };
  const known = input.days.filter((d) => d.adSpend !== null) as Array<{ date: string; adSpend: number }>;
  if (known.length === 0) return { ...base, state: 'UNKNOWN', message: 'Ad spend by day is not known for this range yet.' };
  const over = known.filter((d) => d.adSpend > limit);
  const peak = Math.max(...known.map((d) => d.adSpend));
  if (over.length === 0) return { ...base, state: 'OK', actual: round(peak), message: `The highest day was ${round(peak)}, under the limit of ${limit}.` };
  const excess = over.reduce((sum, d) => sum + (d.adSpend - limit), 0);
  return { ...base, state: 'CROSSED', actual: round(peak), amountAtStake: round(excess), daysOver: over.length, message: `Ad spend went over ${limit} on ${over.length} day${over.length === 1 ? '' : 's'}; the highest was ${round(peak)}.` };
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
  const items = [dailySpend(input), margin(input), refusal(input)];
  const order: Record<GuardrailState, number> = { CROSSED: 0, UNKNOWN: 1, NEEDS_COURIER: 2, OK: 3, NOT_SET: 4 };
  const sorted = [...items].sort((a, b) => order[a.state] - order[b.state]);
  return { items: sorted, crossed: sorted.filter((g) => g.state === 'CROSSED'), anySet: items.some((g) => g.state !== 'NOT_SET') };
}
