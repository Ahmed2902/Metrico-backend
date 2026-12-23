/**
 * Days of ad spend left per ad account (AHM-298). Pure.
 *
 * Meta: the account spending limit minus what counts against it. Meta's `balance` is the bill due, not money left, and no
 * documented field gives a prepaid balance, so an account without a limit is Unknown. TikTok: the documented account balance.
 * Google Ads: neither is read. An amount that is not known is Unknown with a reason, never 0, and never raises a finding.
 */
import type { RecommendationDraft } from '../intelligence/index.js';
import { providerLabel, type AdsProvider } from './ads-labels.js';

export const AD_FUNDS_CONFIG = {
  /** Used when the merchant has not set their own number of days in the Brain. */
  defaultWarningDays: 2,
  spendWindowDays: 7,
  /** The daily sync refreshes the amounts; past this age they no longer describe today. */
  maxAgeHours: 36,
} as const;

/** Meta reads amounts in cents except for these currencies, which have no subdivision (Marketing API, "Currency codes"). */
const META_OFFSET_ONE = new Set(['CLP', 'COP', 'CRC', 'HUF', 'ISK', 'IDR', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']);

export type AdFundsStatus = 'OK' | 'LOW' | 'REACHED' | 'NO_RECENT_SPEND' | 'UNKNOWN';
export interface AdFundsAccountInput {
  id: string;
  providerEntityId: string;
  provider: AdsProvider;
  name: string;
  currency: string | null;
  providerData: unknown;
  lastSyncedAt: Date | null;
  /** Spend in the account's own currency over the window. */
  spendInWindow: number;
}
export interface AdFundsAccount {
  id: string;
  providerEntityId: string;
  provider: AdsProvider;
  displayLabel: string;
  name: string;
  currency: string | null;
  status: AdFundsStatus;
  /** What runs out: the account spending limit (Meta) or the prepaid balance (TikTok). */
  limitedBy: 'SPEND_CAP' | 'BALANCE' | null;
  remaining: number | null;
  spendCap: number | null;
  averageDailySpend: number | null;
  daysLeft: number | null;
  asOf: string | null;
  reason: string | null;
}

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const field = (data: unknown, key: string): number | null => {
  const raw = data && typeof data === 'object' ? (data as Record<string, unknown>)[key] : null;
  if (raw === null || raw === undefined || raw === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
};

function remainingOf(input: AdFundsAccountInput): { limitedBy: 'SPEND_CAP' | 'BALANCE'; remaining: number; spendCap: number | null } | { reason: string } {
  if (!input.currency) return { reason: 'The ad account’s currency is not known.' };
  if (input.provider === 'META') {
    const cap = field(input.providerData, 'spendCapMinor');
    const spent = field(input.providerData, 'amountSpentMinor');
    if (cap === null) return { reason: 'Meta did not report a spending limit for this account.' };
    if (cap <= 0) return { reason: 'This account has no spending limit, and Meta does not share how much prepaid balance is left. Check it in Meta Ads Manager.' };
    if (spent === null) return { reason: 'Meta did not report how much of the spending limit is used.' };
    const offset = META_OFFSET_ONE.has(input.currency) ? 1 : 100;
    return { limitedBy: 'SPEND_CAP', remaining: Math.max(0, (cap - spent) / offset), spendCap: round(cap / offset) };
  }
  if (input.provider === 'TIKTOK') {
    const balance = field(input.providerData, 'balance');
    if (balance === null) return { reason: 'TikTok did not report a balance for this account.' };
    // An account billed by invoice also reports 0, so 0 alone does not prove that the money ran out.
    if (balance <= 0) return { reason: 'TikTok reports a balance of 0. Either it ran out or this account pays by invoice. Check it in TikTok Ads Manager.' };
    return { limitedBy: 'BALANCE', remaining: balance, spendCap: null };
  }
  return { reason: `${providerLabel(input.provider).displayLabel} balance and spending limit are not read yet.` };
}

export function evaluateAdFunds(input: AdFundsAccountInput, warningDays: number, now: Date): AdFundsAccount {
  const averageDailySpend = round(input.spendInWindow / AD_FUNDS_CONFIG.spendWindowDays);
  const base = {
    id: input.id,
    providerEntityId: input.providerEntityId,
    provider: input.provider,
    displayLabel: providerLabel(input.provider).displayLabel,
    name: input.name,
    currency: input.currency,
    averageDailySpend,
    asOf: input.lastSyncedAt?.toISOString() ?? null,
  };
  const unknown = (reason: string): AdFundsAccount => ({ ...base, status: 'UNKNOWN', limitedBy: null, remaining: null, spendCap: null, daysLeft: null, reason });
  const left = remainingOf(input);
  if ('reason' in left) return unknown(left.reason);
  if (!input.lastSyncedAt || now.getTime() - input.lastSyncedAt.getTime() > AD_FUNDS_CONFIG.maxAgeHours * 3_600_000) {
    return unknown('The last sync is too old to say how much is left today.');
  }
  const known = { ...base, limitedBy: left.limitedBy, remaining: round(left.remaining), spendCap: left.spendCap };
  if (left.remaining <= 0) return { ...known, status: 'REACHED', daysLeft: 0, reason: null };
  if (input.spendInWindow <= 0) return { ...known, status: 'NO_RECENT_SPEND', daysLeft: null, reason: `No spend in the last ${AD_FUNDS_CONFIG.spendWindowDays} days, so there is no pace to divide by.` };
  const daysLeft = left.remaining / (input.spendInWindow / AD_FUNDS_CONFIG.spendWindowDays);
  return { ...known, status: daysLeft < warningDays ? 'LOW' : 'OK', daysLeft: round(daysLeft, 1), reason: null };
}

const amount = (value: number, currency: string | null) => `${value.toLocaleString('en-US')} ${currency ?? ''}`.trim();

/** One finding per account that is under the merchant's number of days, or whose limit is used up. */
export function adFundsDrafts(accounts: AdFundsAccount[], warningDays: number, now: Date): RecommendationDraft[] {
  return accounts.flatMap((a): RecommendationDraft[] => {
    if ((a.status !== 'LOW' && a.status !== 'REACHED') || a.remaining === null || a.daysLeft === null) return [];
    const cap = a.limitedBy === 'SPEND_CAP';
    const reached = a.status === 'REACHED';
    const days = a.daysLeft < 1 ? 'less than a day' : `about ${a.daysLeft} days`;
    return [
      {
        ruleId: 'ads_account_funds_low',
        ruleVersion: '1',
        category: 'CAMPAIGN_EFFICIENCY',
        entityType: 'AD_ACCOUNT',
        entityId: a.id,
        externalEntityId: a.providerEntityId,
        entityName: a.name,
        attributionPrecision: 'PROVIDER_REPORTED',
        severity: reached ? 'CRITICAL' : a.daysLeft < 1 ? 'HIGH' : 'MEDIUM',
        title: reached ? `${a.name} has used its whole spending limit` : `${a.name} has ${days} of ad spend left`,
        summary: reached
          ? `The ${a.displayLabel} account spending limit of ${amount(a.spendCap ?? 0, a.currency)} is used up, so its ads stop until the limit is raised or reset.`
          : `${amount(a.remaining, a.currency)} is left ${cap ? 'under the account spending limit' : 'in the account balance'}, at an average of ${amount(a.averageDailySpend ?? 0, a.currency)} a day over the last ${AD_FUNDS_CONFIG.spendWindowDays} days.`,
        suggestedAction: cap
          ? 'Raise or reset the account spending limit in Meta Ads Manager if you want these ads to keep running.'
          : 'Top up the account in TikTok Ads Manager if you want these ads to keep running.',
        impactScore: reached ? 1 : 0.8,
        confidenceScore: 0.9,
        urgencyScore: reached || a.daysLeft < 1 ? 1 : 0.9,
        evidenceQuality: 'HIGH',
        limitations: [{ code: 'AS_OF_LAST_SYNC', message: 'The amount left is as of the last sync, so ads that ran since then have already used some of it.' }],
        observationStart: new Date(now.getTime() - AD_FUNDS_CONFIG.spendWindowDays * 86_400_000),
        observationEnd: now,
        comparisonStart: null,
        comparisonEnd: null,
        evidence: {
          source: 'PROVIDER_REPORTED',
          currency: a.currency,
          funds: { remainingFunds: a.remaining, spendCap: a.spendCap, averageDailySpend: a.averageDailySpend, spendDaysLeft: a.daysLeft, warningDays },
        },
      },
    ];
  });
}
