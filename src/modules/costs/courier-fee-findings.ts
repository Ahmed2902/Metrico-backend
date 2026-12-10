/**
 * Advisor finding for courier overcharges (AHM-275). Pure: one overcharge read in, at most one draft out.
 *
 * It is raised only when the flagged charges for the last 30 days add up to something worth the merchant's time, in the
 * store's own currency. A store whose flags are in another currency raises nothing rather than a converted guess.
 */
import type { RecommendationDraft } from '../intelligence/index.js';
import type { FeeFlag } from './courier-fee-check.js';

export const COURIER_FEE_RULE_VERSION = '1';
export const COURIER_FEE_FINDINGS_DAYS = 30;
/** The month's overcharges must reach this, in the store currency, before a finding is raised. */
export const COURIER_FEE_MIN_TOTAL = 50;
/** At least this many flagged charges, so one odd parcel is not advice. */
export const COURIER_FEE_MIN_FLAGS = 3;

export interface CourierFeeFindingInput {
  range: { from: string; to: string };
  currency: string;
  flags: Array<Pick<FeeFlag, 'type' | 'difference' | 'currencyCode'>>;
}

const day = (value: string, end = false) => new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z`);
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

export function courierFeeFindingDrafts(input: CourierFeeFindingInput): RecommendationDraft[] {
  const mine = input.flags.filter((f) => f.currencyCode === input.currency);
  if (mine.length < COURIER_FEE_MIN_FLAGS) return [];
  const total = Math.round(mine.reduce((sum, f) => sum + f.difference, 0) * 100) / 100;
  if (total < COURIER_FEE_MIN_TOTAL) return [];
  const types = new Set(mine.map((f) => f.type));
  const shown = total.toLocaleString('en-US');
  return [{
    ruleId: 'courier_fee_overcharge',
    ruleVersion: COURIER_FEE_RULE_VERSION,
    category: 'COMMERCE_HEALTH',
    severity: total >= COURIER_FEE_MIN_TOTAL * 10 ? 'HIGH' : 'MEDIUM',
    entityType: 'STORE',
    entityId: null,
    externalEntityId: null,
    entityName: null,
    title: `The courier charged ${shown} ${input.currency} above your expected fees this month`,
    summary: `${mine.length} courier charges in the last ${COURIER_FEE_FINDINGS_DAYS} days were above the fees you set, ${shown} ${input.currency} in all. ${types.has('DELIVERY_FEE_ABOVE_RATE') ? 'Some delivery fees are above the regional rate, which is often a higher zone tier. ' : ''}${types.has('DUPLICATE_RETURN_CHARGE') ? 'Some orders were charged for the return more than once. ' : ''}`.trim(),
    suggestedAction: 'Open Data quality, review the flagged parcels and send the list to your courier account manager to dispute the difference.',
    impactScore: clamp01(total / (COURIER_FEE_MIN_TOTAL * 20)),
    confidenceScore: 0.8,
    urgencyScore: 0.5,
    evidenceQuality: 'MEDIUM',
    attributionPrecision: 'SHOPIFY_COMMERCE',
    limitations: [
      { code: 'EXPECTED_FEES_ARE_THE_MERCHANTS', message: 'The comparison uses the fees you entered. If your agreement changed, update the expected fees.' },
      { code: 'COURIER_FEES_UNVERIFIED', message: 'The courier fee fields have not yet been verified on a live account, so treat the amounts as a lead to check.' },
    ],
    observationStart: day(input.range.from),
    observationEnd: day(input.range.to, true),
    comparisonStart: null,
    comparisonEnd: null,
    evidence: { source: 'COURIER_FEE_CHECK', currency: input.currency, flaggedCharges: mine.length, overcharged: total, types: [...types].sort() },
  }];
}
