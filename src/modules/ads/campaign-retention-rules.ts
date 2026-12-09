/**
 * Customer rules on an ad campaign (AHM-261). Pure.
 *
 * `customers_campaign_low_retention`: the customers a campaign wins come back far less often than the store's customers do.
 * This is advice about where the next budget goes, so it is a HOLD aimed at the campaign's customers (target type
 * CAMPAIGN_CUSTOMERS), not at the campaign: a campaign that also loses money on the first order keeps its own CUT, and this note
 * never replaces it. Money is the repeat contribution the campaign's recent customers lack against an average customer.
 * Nothing fires without enough matured customers for the campaign and a store baseline.
 */
import { moneyRange, unknownMoney, type RecommendationDraft } from '../intelligence/index.js';
import type { CampaignDecisionInput, DecisionWindow } from './ads-decisions.js';

export const LOW_RETENTION_CONFIG = {
  /** Fewer customers than this share of the store's repeat rate is "much less". 0.6 means 40% fewer. */
  belowShareOfStore: 0.6,
  /** And at least this many points under it, so a rate of 3% against 5% is not a finding. */
  minPointGap: 0.05,
  /** The low end is half the estimate: customers repeat over time and the newest ones are still deciding. */
  lowEndShare: 0.5,
  reviewAfterDays: 30,
} as const;

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const pct = (value: number) => `${Math.round(value * 100)}%`;

export function lowRetentionDraft(input: CampaignDecisionInput, window: DecisionWindow, config = LOW_RETENTION_CONFIG): RecommendationDraft | null {
  const ltv = input.ltv;
  if (!ltv || ltv.state !== 'READY' || ltv.repeatRate === null || ltv.storeRepeatRate === null || ltv.horizonDays === null) return null;
  if (input.current.spend <= 0) return null;
  if (ltv.repeatRate > ltv.storeRepeatRate * config.belowShareOfStore || ltv.storeRepeatRate - ltv.repeatRate < config.minPointGap) return null;

  const gapPerCustomer = ltv.storeRepeatContributionPerCustomer !== null && ltv.repeatContributionPerCustomer !== null ? ltv.storeRepeatContributionPerCustomer - ltv.repeatContributionPerCustomer : null;
  const money =
    gapPerCustomer !== null && gapPerCustomer > 0 && ltv.newCustomersLast30Days > 0 && input.currency === input.storeCurrency
      ? (() => {
          const expected = Math.round(gapPerCustomer * ltv.newCustomersLast30Days);
          return moneyRange({
            low: Math.round(expected * config.lowEndShare),
            expected,
            high: expected,
            currency: input.storeCurrency,
            horizonDays: ltv.horizonDays!,
            partial: ltv.contributionState !== 'KNOWN',
            basis: `${ltv.newCustomersLast30Days} customers won in the last 30 days × ${round(gapPerCustomer)} ${input.storeCurrency} less repeat contribution each than an average customer, over ${ltv.horizonDays} days. The low end is half of that: repeat buying takes time and the newest customers are still deciding.`,
          });
        })()
      : unknownMoney('The repeat contribution of these customers, or of an average customer, is not fully known, so the gap is not priced.');

  const less = ltv.repeatRateVsStore !== null ? Math.round(Math.abs(ltv.repeatRateVsStore) * 100) : null;
  return {
    ruleId: 'customers_campaign_low_retention',
    ruleVersion: '1',
    category: 'COMMERCE_HEALTH',
    entityType: 'CAMPAIGN',
    entityId: input.id,
    externalEntityId: input.providerEntityId,
    entityName: input.name,
    attributionPrecision: 'FIRST_PARTY_OBSERVED',
    severity: 'MEDIUM',
    title: `Customers won by ${input.name} rarely come back`,
    summary: `${pct(ltv.repeatRate)} of the ${ltv.customers} customers this campaign won ordered again within ${ltv.horizonDays} days, against ${pct(ltv.storeRepeatRate)} for the store${less !== null ? ` (${less}% fewer)` : ''}.`,
    suggestedAction: `Do not raise the budget of ${input.name} on first-order results alone: only ${pct(ltv.repeatRate)} of its customers reorder within ${ltv.horizonDays} days against ${pct(ltv.storeRepeatRate)} store-wide. Put new budget on a campaign whose customers come back, or test a follow-up offer to these customers.`,
    decision: {
      action: 'HOLD',
      target: { type: 'CAMPAIGN_CUSTOMERS', id: input.id, name: input.name },
      moneyAtStake: money,
      because: [
        { domain: 'CUSTOMERS', summary: `${pct(ltv.repeatRate)} reorder within ${ltv.horizonDays} days against ${pct(ltv.storeRepeatRate)} store-wide, over ${ltv.customers} customers first credited to this campaign.`, evidenceKeys: ['ltv.repeatRate', 'ltv.storeRepeatRate', 'ltv.customers'] },
      ],
      reviewAfterDays: config.reviewAfterDays,
    },
    impactScore: Math.min(1, (ltv.storeRepeatRate - ltv.repeatRate) * 3),
    confidenceScore: 0.6,
    urgencyScore: 0.3,
    evidenceQuality: ltv.customers >= 100 ? 'HIGH' : 'MEDIUM',
    limitations: [
      { code: 'LTV_OBSERVED_NOT_PREDICTED', message: 'Repeat behaviour is what customers have done so far, not a prediction. It sits beside first-order break-even and never replaces it.' },
      { code: 'CUSTOMERS_CREDITED_BY_PIXEL', message: 'A customer is tied to this campaign only when Metrico’s own pixel credited their first order to it.' },
    ],
    observationStart: new Date(window.now.getTime() - 180 * 86_400_000),
    observationEnd: window.currentEnd,
    comparisonStart: null,
    comparisonEnd: null,
    evidence: {
      source: 'METRICO_FIRST_PARTY',
      ltv: { horizonDays: ltv.horizonDays, customers: ltv.customers, repeatRate: ltv.repeatRate, storeRepeatRate: ltv.storeRepeatRate, repeatRateVsStore: ltv.repeatRateVsStore, newCustomersLast30Days: ltv.newCustomersLast30Days },
    },
  };
}
