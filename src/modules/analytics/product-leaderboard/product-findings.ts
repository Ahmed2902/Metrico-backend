import { moneyRange, unknownMoney, type DecisionDraft, type RecommendationDraft } from '../../intelligence/index.js';
import { HIGH_RETURN_MARGIN_POINTS } from './product-status.js';

/**
 * What the Products list already knows about one product and nobody should have to notice by reading it: it is sold below what
 * it costs, far more of it is refunded than of the rest of the store, or it sold well and then stopped while it is in stock.
 * Pure. Every number is the list's own (docs/FINDINGS.md), and an Unknown number never raises a finding.
 */
export const PRODUCT_RULE_VERSION = '1';
export const PRODUCT_FINDINGS_CONFIG = {
  /** At most this many findings per rule, the most expensive first. */
  perRule: 5,
  loss: { minUnits: 5 },
  refunds: { minUnits: 20, minRefunded: 5 },
  /** 8 units in one period and none in the next happens by chance less than once in a thousand. */
  stopped: { minUnits: 8 },
} as const;

export interface ProductFindingRow {
  product: { id: string; title: string; status: string };
  current: { soldUnits: number; refundedUnits: number; netUnits: number; netProductRevenue: number | null; cogs: number | null; contributionBeforeAds: number | null };
  comparison: { soldUnits: number; netUnits: number; contributionBeforeAds: number | null };
  returnRate: { value: number | null };
  stock: { state: 'KNOWN' | 'UNKNOWN'; available: number | null } | null;
}

export interface ProductFindingInput {
  currency: string;
  days: number;
  range: { from: string; to: string };
  comparisonRange: { from: string; to: string };
  storeReturnRatePct: number | null;
  rows: readonly ProductFindingRow[];
}

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const day = (date: string, end = false) => new Date(`${date}T${end ? '23:59:59.999' : '00:00:00.000'}Z`);

export function productFindingDrafts(input: ProductFindingInput): RecommendationDraft[] {
  const { currency, days } = input;
  const money = (value: number) => `${value.toLocaleString('en-US', { maximumFractionDigits: Math.abs(value) < 100 ? 2 : 0 })} ${currency}`;
  const aWeek = (amount: number) => round((amount * 7) / days);
  const atStake = (weekly: number, basis: string): NonNullable<DecisionDraft['moneyAtStake']> => moneyRange({ low: weekly, expected: weekly, high: weekly, currency, horizonDays: 7, basis });
  const top = (found: Array<{ rank: number; draft: RecommendationDraft }>) => found.sort((a, b) => b.rank - a.rank).slice(0, PRODUCT_FINDINGS_CONFIG.perRule).map((f) => f.draft);
  const base = (row: ProductFindingRow) => ({
    ruleVersion: PRODUCT_RULE_VERSION,
    category: 'COMMERCE_HEALTH' as const,
    entityType: 'PRODUCT' as const,
    entityId: row.product.id,
    externalEntityId: null,
    entityName: row.product.title,
    attributionPrecision: 'SHOPIFY_COMMERCE' as const,
    evidenceQuality: 'HIGH' as const,
    observationStart: day(input.range.from),
    observationEnd: day(input.range.to, true),
  });
  const alone = { comparisonStart: null, comparisonEnd: null };

  const losses: Array<{ rank: number; draft: RecommendationDraft }> = [];
  const refunds: typeof losses = [];
  const stopped: typeof losses = [];

  for (const row of input.rows) {
    const { title } = row.product;
    const { current, comparison } = row;

    // 1. Sold for less than it costs, before a single coin of ads, shipping or fees.
    const contribution = current.contributionBeforeAds;
    if (contribution !== null && contribution < 0 && current.cogs !== null && current.netProductRevenue !== null && current.netUnits >= PRODUCT_FINDINGS_CONFIG.loss.minUnits) {
      const loss = -contribution;
      const price = current.netProductRevenue / current.netUnits;
      const cost = current.cogs / current.netUnits;
      losses.push({
        rank: loss,
        draft: {
          ...base(row),
          ...alone,
          ruleId: 'product_sold_at_loss',
          severity: loss >= current.netProductRevenue * 0.2 ? 'HIGH' : 'MEDIUM',
          title: `${title} sells for less than it costs`,
          summary: `Over ${days} days ${title} brought in ${money(price)} a unit after discounts, and one costs you ${money(cost)}. ${current.netUnits} units lost ${money(loss)}, before shipping, fees and ads.`,
          suggestedAction: `Raise what customers pay for ${title} by at least ${money(cost - price)} a unit, through the price or a smaller discount, or stop selling it. If ${money(cost)} is not its real cost, correct the cost first.`,
          decision: {
            action: 'CUT',
            moneyAtStake: atStake(aWeek(loss), `${money(loss)} lost on ${current.netUnits} units over ${days} days, as a week. Shipping, payment fees and ads come on top.`),
            because: [{ domain: 'MARGIN', summary: `It sells for ${money(price)} a unit and costs ${money(cost)}.`, evidenceKeys: ['pricePerUnit', 'costPerUnit', 'productLoss'] }],
            reviewAfterDays: 14,
          },
          impactScore: clamp01(0.4 + loss / Math.max(1, current.netProductRevenue)),
          confidenceScore: 0.95,
          urgencyScore: 0.7,
          limitations: [],
          evidence: { source: 'SHOPIFY_COMMERCE', currency, pricePerUnit: round(price), costPerUnit: round(cost), productLoss: round(loss), units: current.netUnits, netRevenue: round(current.netProductRevenue) },
        },
      });
    }

    // 2. Refunded far more often than the rest of the store.
    const rate = row.returnRate.value;
    const store = input.storeReturnRatePct;
    if (rate !== null && store !== null && current.soldUnits >= PRODUCT_FINDINGS_CONFIG.refunds.minUnits && current.refundedUnits >= PRODUCT_FINDINGS_CONFIG.refunds.minRefunded && rate > store + HIGH_RETURN_MARGIN_POINTS) {
      const extraUnits = ((rate - store) / 100) * current.soldUnits;
      const perUnit = contribution !== null && current.netUnits > 0 ? contribution / current.netUnits : null;
      const weekly = perUnit !== null && perUnit > 0 ? aWeek(extraUnits * perUnit) : null;
      refunds.push({
        rank: extraUnits,
        draft: {
          ...base(row),
          ...alone,
          ruleId: 'product_refunds_high',
          severity: rate >= store + 2 * HIGH_RETURN_MARGIN_POINTS ? 'HIGH' : 'MEDIUM',
          title: `${title} is refunded far more than your other products`,
          summary: `${current.refundedUnits} of ${current.soldUnits} units of ${title} sold over ${days} days were refunded (${rate}%), against ${store}% across the store.`,
          suggestedAction: `Ask the last ${Math.min(5, current.refundedUnits)} customers who returned ${title} why, then fix the size guide, photos or description that misled them, or the batch if it is faulty. Until then, do not put more ads or stock behind it.`,
          decision: {
            action: 'HOLD',
            moneyAtStake: weekly === null ? unknownMoney('The profit of one unit is not known, so the refunds have no amount.') : atStake(weekly, `About ${round(extraUnits, 1)} units refunded above the store's own rate over ${days} days × ${money(perUnit!)} profit a unit, as a week. The cost of taking them back comes on top.`),
            because: [{ domain: 'MARGIN', summary: `${rate}% of units are refunded, against ${store}% across the store.`, evidenceKeys: ['refundedShare', 'storeRefundedShare', 'refundedUnits', 'soldUnits'] }],
            reviewAfterDays: 14,
          },
          impactScore: clamp01((rate - store) / 50),
          confidenceScore: 0.85,
          urgencyScore: 0.5,
          limitations: [
            { code: 'REFUND_REASON_UNKNOWN', message: 'This shows which product is refunded, not why.' },
            { code: 'REFUNDS_INCLUDE_REFUSED', message: 'A parcel refused at the door and then refunded in Shopify is counted here too.' },
          ],
          evidence: { source: 'SHOPIFY_COMMERCE', currency, refundedShare: round(rate / 100, 4), storeRefundedShare: round(store / 100, 4), refundedUnits: current.refundedUnits, soldUnits: current.soldUnits },
        },
      });
    }

    // 3. It sold, it is in stock, and it stopped. Out of stock is the restock rules' job; a product taken off sale is the merchant's choice.
    const available = row.stock?.state === 'KNOWN' ? row.stock.available : null;
    if (current.soldUnits === 0 && comparison.soldUnits >= PRODUCT_FINDINGS_CONFIG.stopped.minUnits && row.product.status === 'ACTIVE' && available !== null && available > 0) {
      const earned = comparison.contributionBeforeAds;
      const weekly = earned !== null && earned > 0 ? aWeek(earned) : null;
      stopped.push({
        rank: earned ?? 0,
        draft: {
          ...base(row),
          ruleId: 'product_stopped_selling',
          severity: 'HIGH',
          title: `${title} stopped selling while it is in stock`,
          summary: `${title} sold ${comparison.soldUnits} units in the ${days} days before and none in the last ${days} days, with ${available} units in stock.`,
          suggestedAction: `Open ${title} in your store as a customer and buy it up to the payment step. If that works, compare its price, photos and collection with ${days} days ago, and put it back in front of customers: ${available} units are waiting.`,
          decision: {
            action: 'FIX_LANDING',
            moneyAtStake: weekly === null ? unknownMoney('What it earned before is not known, because a cost is missing.') : atStake(weekly, `${money(earned!)} earned after product cost in the ${days} days before, as a week.`),
            because: [{ domain: 'FUNNEL', summary: `${comparison.soldUnits} units sold in the period before, none now, with ${available} in stock.`, evidenceKeys: ['soldUnits', 'previousSoldUnits', 'available'] }],
            reviewAfterDays: 7,
          },
          impactScore: 0.6,
          confidenceScore: 0.85,
          urgencyScore: 0.7,
          limitations: [{ code: 'SEASON_NOT_KNOWN', message: 'A product that only sells in its season stops too. Ignore this if that is the reason.' }],
          comparisonStart: day(input.comparisonRange.from),
          comparisonEnd: day(input.comparisonRange.to, true),
          evidence: { source: 'SHOPIFY_COMMERCE', currency, soldUnits: 0, previousSoldUnits: comparison.soldUnits, available },
        },
      });
    }
  }
  return [...top(losses), ...top(refunds), ...top(stopped)];
}
