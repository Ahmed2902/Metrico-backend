/**
 * Customer findings (AHM-188, 05.2). Pure: the customer aggregates go in, rule drafts come out.
 *
 * Every rule reads the same numbers the Customers screen shows, and only fires on KNOWN numbers over enough
 * customers. A missing number never becomes a guess. Lifetime value here is observed so far, not predicted, and
 * the draft says so.
 */
import { unknownMoney, type RecommendationDraft, type RecommendationLimitation } from '../intelligence/index.js';
import { NO_PRODUCT, UNATTRIBUTED, type BreakdownGroup as AnyBreakdownGroup, type Cohort, type PeriodMetrics } from './customer-aggregates.js';

export const CUSTOMER_RULE_VERSION = '1';
/** Customers a period or cohort needs before a rate is trusted. */
export const MIN_PERIOD_CUSTOMERS = 30;
export const MIN_COHORT_CUSTOMERS = 20;
export const MIN_GROUP_CUSTOMERS = 15;
const REPEAT_DROP_POINTS = 0.05;
const REPEAT_DROP_RELATIVE = 0.15;
const LTV_MULTIPLE = 1.5;
const COHORT_PREVIOUS = 3;
const COHORT_MAX_MONTH = 3;
const COHORT_RELATIVE_GAP = 0.2;
const COHORT_MIN_POINTS = 0.03;
const PRODUCT_RETENTION_MIN_CUSTOMERS = 30;
const PRODUCT_RETENTION_MIN_BASELINE = 100;
const PRODUCT_RETENTION_MULTIPLE = 1.5;
const PRODUCT_RETENTION_MIN_POINTS = 0.08;

/** A group that can be named, so it can be compared and recommended. */
type BreakdownGroup = AnyBreakdownGroup & { key: string };
const isNamed = (group: AnyBreakdownGroup): group is BreakdownGroup => group.key !== null;

export type CustomerCourierMode = 'NO_COURIER' | 'COURIER_CONFIRMED' | 'COURIER_CONNECTED_OUTCOMES_PENDING';

export interface CustomerFindingInput {
  currency: string;
  /** The observation window of the repeat-rate rule. */
  period: PeriodMetrics;
  previous: PeriodMetrics | null;
  cohorts: Cohort[];
  breakdowns: { channel: AnyBreakdownGroup[]; firstProduct: AnyBreakdownGroup[] };
  courierMode: CustomerCourierMode;
}

const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const day = (date: string, end = false) => new Date(`${date}T${end ? '23:59:59.999' : '00:00:00.000'}Z`);
const monthEnd = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));
};

export function customerFindingDrafts(input: CustomerFindingInput): RecommendationDraft[] {
  const drafts: RecommendationDraft[] = [];
  const limitations: RecommendationLimitation[] = [
    ...(input.courierMode === 'COURIER_CONNECTED_OUTCOMES_PENDING'
      ? [{ code: 'COURIER_OUTCOMES_PENDING', message: 'Courier-confirmed outcomes do not feed customer numbers, so revenue is assumed at order creation.' }]
      : []),
  ];
  const base = {
    ruleVersion: CUSTOMER_RULE_VERSION,
    category: 'COMMERCE_HEALTH' as const,
    entityType: 'STORE' as const,
    entityId: null,
    attributionPrecision: 'SHOPIFY_COMMERCE' as const,
  };

  // 1. The repeat rate fell against the previous period.
  const { period, previous } = input;
  if (previous && period.repeatRate !== null && previous.repeatRate !== null && period.customers >= MIN_PERIOD_CUSTOMERS && previous.customers >= MIN_PERIOD_CUSTOMERS) {
    const drop = previous.repeatRate - period.repeatRate;
    const relative = previous.repeatRate > 0 ? drop / previous.repeatRate : 0;
    if (drop >= REPEAT_DROP_POINTS && relative >= REPEAT_DROP_RELATIVE) {
      drafts.push({
        ...base,
        ruleId: 'customers_repeat_rate_dropping',
        externalEntityId: null,
        severity: drop >= 0.15 ? 'HIGH' : drop >= 0.08 ? 'MEDIUM' : 'LOW',
        title: 'Fewer customers are buying again',
        summary: `The repeat rate fell from ${Math.round(previous.repeatRate * 100)}% to ${Math.round(period.repeatRate * 100)}% against the previous period.`,
        suggestedAction: `Send a follow-up offer to customers whose last order was more than 30 days ago, and restock or fix shipping on the products they bought: the repeat rate fell from ${Math.round(previous.repeatRate * 100)}% to ${Math.round(period.repeatRate * 100)}% (${Math.round(drop * 100)} points).`,
        impactScore: clamp01(relative),
        confidenceScore: 0.75,
        urgencyScore: 0.5,
        evidenceQuality: 'MEDIUM',
        limitations,
        observationStart: day(period.range.from),
        observationEnd: day(period.range.to, true),
        comparisonStart: day(previous.range.from),
        comparisonEnd: day(previous.range.to, true),
        evidence: {
          currency: input.currency,
          source: 'CUSTOMER_AGGREGATES',
          repeatRate: round(period.repeatRate),
          previousRepeatRate: round(previous.repeatRate),
          customers: period.customers,
          previousCustomers: previous.customers,
          changes: { repeatRate: round(-relative) },
        },
      });
    }
  }

  // Customers whose first product cannot be decided may belong to any product, so they are on neither side of a comparison, and it is said.
  const products = input.breakdowns.firstProduct.filter(isNamed);
  const undecided = input.breakdowns.firstProduct.filter((g) => !isNamed(g)).reduce((sum, g) => sum + g.customers, 0);
  const undecidedLimit: RecommendationLimitation[] = undecided > 0
    ? [{ code: 'FIRST_PRODUCT_NOT_KNOWN', message: `${undecided} customers are left out of this comparison: an order line of their first order cannot be read, so their first product is not known.` }]
    : [];

  // 2 and 3. A first-order channel or product whose customers are worth much more than the rest.
  const dimensions = [
    { ruleId: 'customers_channel_ltv_better', groups: input.breakdowns.channel.filter(isNamed), limits: [] as RecommendationLimitation[], skip: UNATTRIBUTED, noun: 'first-order channel', action: (label: string, multiple: number) => `Test up to 20% more budget on "${label}" and compare repeat orders after 30 days: customers who first came from it have spent ${multiple} times as much each as the rest.` },
    { ruleId: 'customers_product_ltv_better', groups: products, limits: undecidedLimit, skip: NO_PRODUCT, noun: 'first product', action: (label: string, multiple: number) => `Lead your ads and first-order offers with "${label}": customers whose first order included it have spent ${multiple} times as much each as the rest.` },
  ] as const;
  for (const dimension of dimensions) {
    const measured = dimension.groups.filter((g) => g.customers >= MIN_GROUP_CUSTOMERS && g.revenuePerCustomer !== null);
    let best: { group: BreakdownGroup; baseline: number; multiple: number } | null = null;
    for (const group of measured) {
      if (group.key === dimension.skip) continue;
      const others = measured.filter((g) => g.key !== group.key);
      const customers = others.reduce((s, g) => s + g.customers, 0);
      if (customers === 0) continue;
      const baseline = others.reduce((s, g) => s + g.revenuePerCustomer! * g.customers, 0) / customers;
      if (baseline <= 0) continue;
      const multiple = group.revenuePerCustomer! / baseline;
      if (multiple >= LTV_MULTIPLE && (!best || multiple > best.multiple)) best = { group, baseline, multiple };
    }
    if (!best) continue;
    const to = period.range.to;
    drafts.push({
      ...base,
      ruleId: dimension.ruleId,
      externalEntityId: best.group.key,
      entityName: best.group.label,
      severity: 'LOW',
      title: `Customers from one ${dimension.noun} are worth much more`,
      summary: `Customers whose first order came from "${best.group.label}" have spent ${round(best.multiple, 1)} times as much each as the others so far.`,
      suggestedAction: dimension.action(best.group.label, round(best.multiple, 1)),
      impactScore: clamp01((best.multiple - 1) / 3),
      confidenceScore: 0.6,
      urgencyScore: 0.2,
      evidenceQuality: 'MEDIUM',
      limitations: [...limitations, ...dimension.limits, { code: 'LTV_OBSERVED_NOT_PREDICTED', message: 'Lifetime value is what customers have spent so far, not a prediction. Older customers have had longer to spend.' }],
      observationStart: day(`${to.slice(0, 4)}-01-01`),
      observationEnd: day(to, true),
      comparisonStart: null,
      comparisonEnd: null,
      evidence: {
        currency: input.currency,
        source: 'CUSTOMER_AGGREGATES',
        customers: best.group.customers,
        repeatRate: best.group.repeatRate,
        revenuePerCustomer: round(best.group.revenuePerCustomer!, 2),
        baselineRevenuePerCustomer: round(best.baseline, 2),
        multiple: round(best.multiple, 2),
      },
    });
  }

  // 3b. A first product whose customers come back much more often: lead the ads with it (AHM-261). Stock gates it: a RESTOCK on the
  // same product outranks this SCALE, so it is never pushed into an empty shelf.
  {
    const measured = products.filter((g) => g.key !== NO_PRODUCT && g.customers >= PRODUCT_RETENTION_MIN_CUSTOMERS && g.repeatRate !== null);
    let best: { group: BreakdownGroup; baseline: number } | null = null;
    for (const group of measured) {
      const others = products.filter((g) => g.key !== group.key && g.repeatRate !== null);
      const customers = others.reduce((t, g) => t + g.customers, 0);
      if (customers < PRODUCT_RETENTION_MIN_BASELINE) continue;
      const baseline = others.reduce((t, g) => t + g.repeatRate! * g.customers, 0) / customers;
      if (baseline <= 0) continue;
      if (group.repeatRate! >= baseline * PRODUCT_RETENTION_MULTIPLE && group.repeatRate! - baseline >= PRODUCT_RETENTION_MIN_POINTS && (!best || group.repeatRate! / baseline > best.group.repeatRate! / best.baseline)) best = { group, baseline };
    }
    if (best) {
      const pctOf = (v: number) => `${Math.round(v * 100)}%`;
      drafts.push({
        ...base,
        ruleId: 'customers_first_product_retention',
        externalEntityId: best.group.key,
        entityName: best.group.label,
        severity: 'LOW',
        title: `Customers who first buy ${best.group.label} come back`,
        summary: `${pctOf(best.group.repeatRate!)} of the ${best.group.customers} customers whose first order included "${best.group.label}" ordered again, against ${pctOf(best.baseline)} of everyone else.`,
        suggestedAction: `Lead your ads and first-order offers with "${best.group.label}": ${pctOf(best.group.repeatRate!)} of the customers who start with it reorder, against ${pctOf(best.baseline)} for the rest.`,
        decision: {
          action: 'SCALE',
          target: { type: 'PRODUCT', id: best.group.key, name: best.group.label },
          moneyAtStake: unknownMoney('The extra repeat orders from leading with this product are not priced: how many more customers an ad would start with it is not known.'),
          because: [{ domain: 'CUSTOMERS', summary: `${pctOf(best.group.repeatRate!)} of its first-time customers ordered again, against ${pctOf(best.baseline)} for the rest, over ${best.group.customers} customers.`, evidenceKeys: ['repeatRate', 'baselineRepeatRate', 'customers'] }],
          reviewAfterDays: 30,
        },
        impactScore: clamp01((best.group.repeatRate! / best.baseline - 1) / 3),
        confidenceScore: 0.55,
        urgencyScore: 0.2,
        evidenceQuality: 'MEDIUM',
        limitations: [...limitations, ...undecidedLimit, { code: 'LTV_OBSERVED_NOT_PREDICTED', message: 'Repeat behaviour is what customers have done so far, not a prediction. Older customers have had longer to come back.' }],
        observationStart: day(`${period.range.to.slice(0, 4)}-01-01`),
        observationEnd: day(period.range.to, true),
        comparisonStart: null,
        comparisonEnd: null,
        evidence: { currency: input.currency, source: 'CUSTOMER_AGGREGATES', customers: best.group.customers, repeatRate: best.group.repeatRate, baselineRepeatRate: round(best.baseline) },
      });
    }
  }

  // 4. The newest cohort retains worse than the three before it.
  const candidates = input.cohorts.filter((c) => c.customers >= MIN_COHORT_CUSTOMERS);
  const latest = candidates[candidates.length - 1];
  if (latest && candidates.length > COHORT_PREVIOUS) {
    const previousThree = candidates.slice(-1 - COHORT_PREVIOUS, -1);
    // The latest month the newest cohort has fully lived through (up to month 3) is the one compared.
    let m = COHORT_MAX_MONTH;
    while (m >= 1 && !(latest.months[m]?.complete && latest.months[m]!.retention !== null)) m--;
    const now = m >= 1 ? latest.months[m]! : null;
    const earlier = m >= 1 ? previousThree.map((c) => c.months[m]).filter((x) => x && x.complete && x.retention !== null) : [];
    if (now && earlier.length === COHORT_PREVIOUS) {
      const mean = earlier.reduce((s, x) => s + x!.retention!, 0) / earlier.length;
      const gap = mean - now.retention!;
      if (mean > 0 && gap / mean >= COHORT_RELATIVE_GAP && gap >= COHORT_MIN_POINTS) {
        drafts.push({
          ...base,
          ruleId: 'customers_cohort_retaining_worse',
          externalEntityId: latest.cohort,
          entityName: `${latest.cohort} customers`,
          severity: gap / mean >= 0.4 ? 'MEDIUM' : 'LOW',
          title: 'A new group of customers is coming back less often',
          summary: `${Math.round(now.retention! * 100)}% of customers who first bought in ${latest.cohort} ordered again in month ${m}, against ${Math.round(mean * 100)}% for the three cohorts before.`,
          suggestedAction: `Split the ${latest.cohort} customers by first channel, first product and discount code in Customers and stop whichever source is new to this group: ${Math.round(now.retention! * 100)}% reordered by month ${m} against ${Math.round(mean * 100)}% for the three groups before.`,
          impactScore: clamp01(gap / mean),
          confidenceScore: 0.65,
          urgencyScore: 0.4,
          evidenceQuality: 'MEDIUM',
          limitations,
          observationStart: day(`${latest.cohort}-01`),
          observationEnd: monthEnd(latest.cohort),
          comparisonStart: day(`${previousThree[0]!.cohort}-01`),
          comparisonEnd: monthEnd(previousThree[previousThree.length - 1]!.cohort),
          evidence: {
            currency: input.currency,
            source: 'CUSTOMER_AGGREGATES',
            cohort: latest.cohort,
            cohortMonth: m,
            customers: latest.customers,
            retentionRate: round(now.retention!),
            baselineRetentionRate: round(mean),
            changes: { retentionRate: round(-gap / mean) },
          },
        });
      }
    }
  }
  return drafts;
}
