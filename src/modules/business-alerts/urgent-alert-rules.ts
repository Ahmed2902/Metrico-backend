/**
 * Urgent alerts (AHM-299): the few problems that cannot wait for the 03:00 run. Pure: numbers other modules measured go in, alerts
 * come out. An unknown number never raises an alert.
 */
import type { AdFundsAccount, SpendToday } from '../ads/index.js';
import type { Guardrail } from '../business-performance/index.js';
import type { RecommendationDraft } from '../intelligence/index.js';
import type { RefusalsToday } from '../shipments/index.js';

export const URGENT_ALERT_TYPES = ['SPEND_NO_ORDERS', 'AD_FUNDS', 'REFUSALS', 'GUARDRAIL'] as const;
export type UrgentAlertType = (typeof URGENT_ALERT_TYPES)[number];

export const URGENT_ALERT_CONFIG = {
  /** A campaign must have spent this many times the most one order may cost. */
  spendOverBreakEvenCpa: 2,
  fundsUnderDays: 1,
  refusalsOverAverage: 2,
  /** One or two refusals are an ordinary day for a small store, whatever the average is. */
  minRefusals: 3,
  maxNamed: 3,
} as const;

export interface UrgentAlertInput {
  /** Store-local day, `YYYY-MM-DD`, and the week it belongs to. */
  day: string;
  week: string;
  spendToday: SpendToday | null;
  funds: AdFundsAccount[] | null;
  refusals: RefusalsToday | null;
  /** The merchant's own limits, as the guardrails read answers them. */
  guardrails: Guardrail[] | null;
}

export interface UrgentAlertDraft {
  type: UrgentAlertType;
  dedupeKey: string;
  headline: string;
  detail: string;
  /** The Metrico screen to open. */
  screen: string;
}

const money = (value: number, currency: string | null) => `${(Math.round(value * 100) / 100).toLocaleString('en-US')} ${currency ?? ''}`.trim();
const listNames = (names: string[], max: number) => (names.length > max ? `${names.slice(0, max).join(', ')} and ${names.length - max} more` : names.join(', '));

export function campaignsOverLimit(spend: SpendToday | null, config = URGENT_ALERT_CONFIG) {
  return (spend?.withoutOrders ?? []).filter((c) => c.spend > c.breakEvenCpa * config.spendOverBreakEvenCpa).sort((a, b) => b.spend - a.spend);
}

export function refusalsSpiked(refusals: RefusalsToday | null, config = URGENT_ALERT_CONFIG): refusals is RefusalsToday & { today: number; dailyAverage: number } {
  if (!refusals?.courierConnected || refusals.today === null || refusals.dailyAverage === null) return false;
  return refusals.today >= config.minRefusals && refusals.today > refusals.dailyAverage * config.refusalsOverAverage;
}

/** The daily spending limit is checked on today's spend, which the guardrails read (finished days only) leaves for tomorrow. */
function spendLimitToday(input: UrgentAlertInput) {
  const limit = input.guardrails?.find((g) => g.key === 'MAX_DAILY_AD_SPEND')?.limit ?? null;
  const spend = input.spendToday?.totalSpend ?? null;
  return limit !== null && spend !== null && spend > limit ? { limit, spend, currency: input.spendToday!.currency } : null;
}
const slowGuardrails = (input: UrgentAlertInput) => (input.guardrails ?? []).filter((g) => g.state === 'CROSSED' && g.key !== 'MAX_DAILY_AD_SPEND');

export function evaluateUrgentAlerts(input: UrgentAlertInput, config = URGENT_ALERT_CONFIG): UrgentAlertDraft[] {
  const out: UrgentAlertDraft[] = [];

  const campaigns = campaignsOverLimit(input.spendToday, config);
  if (campaigns.length > 0) {
    const spend = campaigns.reduce((sum, c) => sum + c.spend, 0);
    out.push({
      type: 'SPEND_NO_ORDERS',
      dedupeKey: `SPEND_NO_ORDERS|${input.day}`,
      headline: campaigns.length === 1 ? `${campaigns[0]!.name} is spending today with no orders` : `${campaigns.length} campaigns are spending today with no orders`,
      detail: `${money(spend, input.spendToday!.currency)} spent so far today and no order credited to ${campaigns.length === 1 ? 'it' : 'them'}. That is more than ${config.spendOverBreakEvenCpa} times what one order can cost before it loses money. ${campaigns.length === 1 ? '' : `Campaigns: ${listNames(campaigns.map((c) => c.name), config.maxNamed)}. `}Check the ads, the landing page and the checkout.`,
      screen: 'Ads',
    });
  }

  const funds = (input.funds ?? []).filter((a) => a.status === 'REACHED' || (a.daysLeft !== null && a.daysLeft < config.fundsUnderDays));
  if (funds.length > 0) {
    const stopped = funds.filter((a) => a.status === 'REACHED');
    out.push({
      type: 'AD_FUNDS',
      dedupeKey: `AD_FUNDS|${input.day}`,
      headline: stopped.length > 0 ? `${listNames(stopped.map((a) => a.name), config.maxNamed)} reached the account spending limit` : `${listNames(funds.map((a) => a.name), config.maxNamed)} has less than a day of ad spend left`,
      detail: `${funds.map((a) => (a.status === 'REACHED' ? `${a.name}: the spending limit is used up` : `${a.name}: ${money(a.remaining ?? 0, a.currency)} left at ${money(a.averageDailySpend ?? 0, a.currency)} a day`)).join('. ')}. These ads stop until you top up or raise the limit on the ad platform.`,
      screen: 'Ads',
    });
  }

  if (refusalsSpiked(input.refusals, config)) {
    out.push({
      type: 'REFUSALS',
      dedupeKey: `REFUSALS|${input.day}`,
      headline: `${input.refusals.today} parcels were refused at the door today`,
      detail: `Your usual day has ${Math.round(input.refusals.dailyAverage * 10) / 10}, averaged over the last ${input.refusals.averageOverDays} days. Every refusal costs shipping both ways. Call the customers whose parcels are out for delivery.`,
      screen: 'Delivery',
    });
  }

  const today = spendLimitToday(input);
  if (today) {
    out.push({
      type: 'GUARDRAIL',
      dedupeKey: `GUARDRAIL|MAX_DAILY_AD_SPEND|${input.day}`,
      headline: 'Ad spend today is over your daily limit',
      detail: `${money(today.spend, today.currency)} spent so far today against your limit of ${money(today.limit, today.currency)}. Metrico does not stop ads; lower the budgets on the ad platform if this was not planned.`,
      screen: 'Ads',
    });
  }
  // These are read over 30 days, so a limit stays crossed for a while. Once a week each, not every day.
  for (const g of slowGuardrails(input)) {
    out.push({ type: 'GUARDRAIL', dedupeKey: `GUARDRAIL|${g.key}|${input.week}`, headline: g.key === 'MAX_REFUSAL_RATE' ? 'Refusals are over your limit' : 'Your margin is under your limit', detail: g.message, screen: g.key === 'MAX_REFUSAL_RATE' ? 'Delivery' : 'Business' });
  }
  return out;
}

/** The same problems as Advisor findings, so nothing lives only in an email. Ad account funds have their own finding (`ads_account_funds_low`). */
export function urgentFindingDrafts(input: UrgentAlertInput, now: Date): RecommendationDraft[] {
  const start = new Date(`${input.day}T00:00:00.000Z`);
  const base = { ruleVersion: '1', attributionPrecision: 'STORE' as const, limitations: [], observationStart: start, observationEnd: now, comparisonStart: null, comparisonEnd: null, evidenceQuality: 'HIGH' as const, confidenceScore: 0.8 };
  const store = { entityType: 'STORE' as const, entityId: null, externalEntityId: null };
  const out: RecommendationDraft[] = campaignsOverLimit(input.spendToday).map((c) => ({
    ...base,
    ruleId: 'ads_spend_today_no_orders',
    category: 'CAMPAIGN_EFFICIENCY',
    entityType: 'CAMPAIGN',
    entityId: c.id,
    externalEntityId: c.providerEntityId,
    entityName: c.name,
    attributionPrecision: 'FIRST_PARTY_OBSERVED',
    severity: 'HIGH',
    title: `${c.name} is spending today with no orders`,
    summary: `${money(c.spend, input.spendToday!.currency)} spent so far today with no order credited to it, against a break-even cost per order of ${money(c.breakEvenCpa, input.spendToday!.currency)}.`,
    suggestedAction: `Open the ad’s landing page and place a test order. If both work, lower the budget of ${c.name} for today.`,
    impactScore: 0.7,
    urgencyScore: 1,
    limitations: [{ code: 'TODAY_NOT_FINISHED', message: 'Today is not over, and an order can still come from people who clicked earlier.' }],
    evidence: { source: 'METRICO_FIRST_PARTY', currency: input.spendToday!.currency, today: { spend: c.spend, breakEvenCpa: c.breakEvenCpa, creditedOrders: 0 } },
  }));
  if (refusalsSpiked(input.refusals)) {
    out.push({
      ...base, ...store,
      ruleId: 'delivery_refusals_spike',
      category: 'COMMERCE_HEALTH',
      severity: 'HIGH',
      title: 'Far more parcels than usual were refused today',
      summary: `${input.refusals.today} parcels were refused at the door today against ${Math.round(input.refusals.dailyAverage * 10) / 10} on a usual day.`,
      suggestedAction: 'Call the customers whose parcels are out for delivery, and check whether the refusals share a product, a city or a campaign.',
      impactScore: 0.7,
      urgencyScore: 1,
      evidence: { source: 'COURIER', refusals: { refusedOrders: input.refusals.today, dailyAverage: input.refusals.dailyAverage, averageOverDays: input.refusals.averageOverDays } },
    });
  }
  const today = spendLimitToday(input);
  if (today) {
    out.push({
      ...base, ...store,
      ruleId: 'guardrail_daily_spend_crossed',
      category: 'CAMPAIGN_EFFICIENCY',
      severity: 'HIGH',
      title: 'Ad spend today is over your daily limit',
      summary: `${money(today.spend, today.currency)} spent so far today against your limit of ${money(today.limit, today.currency)}.`,
      suggestedAction: 'Lower the budgets on the ad platform if this was not planned, or change the limit in the Business Brain.',
      impactScore: 0.6,
      urgencyScore: 0.9,
      evidence: { source: 'PROVIDER_REPORTED', currency: today.currency, today: { spend: today.spend, spendLimit: today.limit } },
    });
  }
  for (const g of slowGuardrails(input)) {
    const refusal = g.key === 'MAX_REFUSAL_RATE';
    out.push({
      ...base, ...store,
      ruleId: refusal ? 'guardrail_refusal_rate_crossed' : 'guardrail_margin_crossed',
      category: 'COMMERCE_HEALTH',
      severity: 'HIGH',
      title: refusal ? 'Refusals are over the limit you set' : 'Your margin is under the limit you set',
      summary: g.message,
      suggestedAction: refusal ? 'Confirm cash-on-delivery orders before they ship, starting with the products and cities that come back most.' : 'Open Business to see which cost takes the biggest share, or change the limit in the Business Brain.',
      observationStart: new Date(now.getTime() - 30 * 86_400_000),
      impactScore: 0.7,
      urgencyScore: 0.7,
      evidence: { source: 'STORE', guardrail: { limitPercent: g.limit, actualPercent: g.actual } },
    });
  }
  return out;
}

/** Whether a store-local hour falls in quiet time. Equal hours mean there is none. */
export function isQuietHour(hour: number, from: number, to: number): boolean {
  if (from === to) return false;
  return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}
