/**
 * Findings about products the courier brings back (AHM-266). Pure: one outcomes read in, drafts out.
 *
 * A parcel refused at the door costs the merchant the courier's fees both ways and the sale. The courier does not say
 * *why* it was refused, so this only says which product, how often, against the store's own average, and the fees paid.
 */
import type { RecommendationDraft } from '../intelligence/index.js';
import type { CourierOutcomeSummary, GroupOutcome } from './courier-outcomes.js';

export const COURIER_PRODUCT_RULE_VERSION = '1';
/** Orders with a final outcome the store needs before its own average means anything. */
export const MIN_STORE_FINAL_ORDERS = 30;
/** Orders with a final outcome a product needs before its rate is a signal. */
export const MIN_PRODUCT_FINAL_ORDERS = 10;
/** A product must be refused at least this often, and this many times the store average. */
export const MIN_REFUSAL_RATE = 0.15;
export const MIN_TIMES_STORE_AVERAGE = 1.5;
export const HIGH_REFUSAL_RATE = 0.3;

const pct = (value: number) => `${Math.round(value * 100)}%`;
const day = (value: string, end = false) => new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z`);
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

export interface CourierProductFindingInput {
  range: { from: string; to: string };
  currency: string;
  summary: Pick<CourierOutcomeSummary, 'final' | 'returnedToOrigin' | 'returnToOriginRate' | 'byProduct'>;
}

function feesIn(group: GroupOutcome, currency: string): { amount: number; partial: boolean } {
  const known = group.refusalFees.byCurrency.find((c) => c.currencyCode === currency)?.amount ?? 0;
  const otherCurrency = group.refusalFees.byCurrency.some((c) => c.currencyCode !== currency);
  return { amount: known, partial: group.refusalFees.parcelsWithoutFee > 0 || otherCurrency };
}

export function courierProductFindingDrafts(input: CourierProductFindingInput): RecommendationDraft[] {
  const { summary } = input;
  const storeRate = summary.returnToOriginRate.value;
  if (storeRate === null || summary.final < MIN_STORE_FINAL_ORDERS) return [];
  const drafts: RecommendationDraft[] = [];
  for (const group of summary.byProduct) {
    const rate = group.returnToOriginRate.value;
    if (rate === null || group.final < MIN_PRODUCT_FINAL_ORDERS || group.lowSample) continue;
    if (rate < MIN_REFUSAL_RATE || rate < storeRate * MIN_TIMES_STORE_AVERAGE) continue;
    const fees = feesIn(group, input.currency);
    const paid = fees.amount > 0 ? ` The courier fees on those parcels came to ${Math.round(fees.amount).toLocaleString('en-US')} ${input.currency}${fees.partial ? ' or more (some parcels gave no fee)' : ''}.` : '';
    drafts.push({
      ruleId: 'delivery_product_refusal_loss',
      ruleVersion: COURIER_PRODUCT_RULE_VERSION,
      category: 'COMMERCE_HEALTH',
      severity: rate >= HIGH_REFUSAL_RATE ? 'HIGH' : 'MEDIUM',
      entityType: 'PRODUCT',
      entityId: group.key,
      externalEntityId: null,
      entityName: group.label,
      title: `${group.label} is refused ${pct(rate)} of the time`,
      summary: `${group.returnedToOrigin} of ${group.final} finished orders for ${group.label} came back without being delivered (${pct(rate)}), against ${pct(storeRate)} across the store.${paid} The courier does not say why a parcel is refused.`,
      suggestedAction: `Confirm each ${group.label} order by phone before it ships, and check that its page, photos and price match what arrives: ${pct(rate)} are refused against ${pct(storeRate)} for the store.`,
      impactScore: clamp01((rate - storeRate) * 2),
      confidenceScore: group.final >= 30 ? 0.85 : 0.7,
      urgencyScore: rate >= HIGH_REFUSAL_RATE ? 0.7 : 0.5,
      evidenceQuality: group.final >= 30 ? 'HIGH' : 'MEDIUM',
      attributionPrecision: 'SHOPIFY_COMMERCE',
      limitations: [
        { code: 'REFUSAL_REASON_UNKNOWN', message: 'The courier does not say why a parcel was refused, so this shows where it happens, not the cause.' },
        ...(fees.partial ? [{ code: 'REFUSAL_FEES_PARTIAL', message: 'Some refused parcels have no courier fee on record, so the fees shown are a minimum.' }] : []),
      ],
      observationStart: day(input.range.from),
      observationEnd: day(input.range.to, true),
      comparisonStart: null,
      comparisonEnd: null,
      evidence: {
        source: 'COURIER_OUTCOMES',
        currency: input.currency,
        finalOrders: group.final,
        refusedOrders: group.returnedToOrigin,
        refusalRate: rate,
        storeRefusalRate: storeRate,
        courierFeesPaid: fees.amount,
      },
    });
  }
  return drafts;
}
