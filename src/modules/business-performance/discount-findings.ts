/**
 * Discount codes that cost more than the sale earns (AHM-255). Pure: the orders that used one code, grouped by code and product,
 * go in; rule drafts come out.
 *
 * What is worked out, from the store's own costs:
 *  - What a unit leaves after the discount: net revenue × (1 − the store's shipping, fee and return share) − product cost.
 *  - That is the most ads could cost per order before the sale loses money: the product's ad break-even at that discount.
 *  - A code is flagged when it is at or below zero (a loss on every sale before ads), or below what the store's ads cost per order.
 * A product whose cost is unknown is never judged: Metrico says so instead (a `FILL_COSTS` note), it does not guess.
 */
import { changeOf, moneyRange, unknownMoney, type RecommendationDraft, type RecommendationLimitation } from '../intelligence/index.js';
import type { DiscountGroup } from './discount-economics.repository.js';

export const DISCOUNT_RULE_VERSION = '1';
/** Days of orders read. */
export const DISCOUNT_FINDINGS_DAYS = 28;
/** At most this many codes are raised in one run, the costliest first. */
export const MAX_DISCOUNT_FINDINGS = 5;
/** A group needs at least this share of its lines to have a known product cost before it is judged. */
const MIN_KNOWN_LINE_SHARE = 0.8;
const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const money = (value: number, currency: string) => `${Math.round(value).toLocaleString('en-US')} ${currency}`;
const pct = (value: number) => `${Math.round(value * 100)}%`;
const perWeek = (amount: number, days: number) => Math.round((amount * 7) / days);

export interface DiscountFindingInput {
  currency: string;
  range: { from: string; to: string };
  days: number;
  /** The store's shipping, fee and return share of net revenue, from the Money statement. Null when nothing is known. */
  variableRatio: { ratio: number | null; known: boolean };
  /** Ad spend over the same days ÷ orders. Null when ad spend or orders are not known. */
  adCostPerOrder: number | null;
  groups: DiscountGroup[];
}

const NOT_AFTER_FEES: RecommendationLimitation = { code: 'DISCOUNT_BEFORE_SHIPPING_FEES', message: 'The store’s shipping, payment fee and return costs are not fully known, so the real margin is lower than shown.' };
const ADS_ARE_BLENDED: RecommendationLimitation = { code: 'AD_COST_IS_BLENDED', message: 'Ad cost per order is the store’s overall figure, not what ads cost for this code’s orders.' };

interface Verdict {
  contribution: number;
  perOrder: number;
  case: 'LOSS' | 'BELOW_ADS';
}

function judge(group: DiscountGroup, v: number, adCost: number | null): Verdict | null {
  const contribution = group.revenue * (1 - v) - group.cogs;
  const perOrder = contribution / group.orders;
  if (contribution <= 0) return { contribution, perOrder, case: 'LOSS' };
  if (adCost !== null && perOrder < adCost) return { contribution, perOrder, case: 'BELOW_ADS' };
  return null;
}

export function discountFindingDrafts(input: DiscountFindingInput): RecommendationDraft[] {
  const { currency, days } = input;
  // Without any variable-cost figure, a loss before shipping, fees and returns is still a loss, so case LOSS can be raised; the ads comparison cannot.
  const v = input.variableRatio.ratio ?? 0;
  const adCost = input.variableRatio.known ? input.adCostPerOrder : null;
  const found: Array<{ group: DiscountGroup; verdict: Verdict; loss: number }> = [];
  const costsUnknown = new Map<string, { orders: number; products: Set<string> }>();

  for (const group of input.groups) {
    const lines = group.knownLines + group.unknownLines;
    if (lines === 0) continue;
    if (group.knownLines / lines < MIN_KNOWN_LINE_SHARE || group.units <= 0 || group.revenue <= 0) {
      // Lines that cannot be read are not a missing cost: filling in costs would not help, so that is not asked for.
      if (group.unreadableLines > 0 && group.unreadableLines === group.unknownLines) continue;
      const entry = costsUnknown.get(group.code) ?? { orders: 0, products: new Set<string>() };
      entry.orders += group.orders;
      entry.products.add(group.productName);
      costsUnknown.set(group.code, entry);
      continue;
    }
    const verdict = judge(group, v, adCost);
    if (!verdict) continue;
    // Lost per order against break-even: the whole loss for a code that never pays, the shortfall against ad cost otherwise.
    const loss = verdict.case === 'LOSS' ? -verdict.contribution : (adCost! - verdict.perOrder) * group.orders;
    found.push({ group, verdict, loss });
  }

  const drafts: RecommendationDraft[] = found
    .sort((a, b) => b.loss - a.loss)
    .slice(0, MAX_DISCOUNT_FINDINGS)
    .map(({ group, verdict, loss }) => {
      const list = group.revenue + group.discount; // what the same units would have brought in with no discount
      const depth = list > 0 ? group.discount / list : null;
      // The deepest discount that keeps each order at or above its threshold: zero, or what the store's ads cost per order.
      const threshold = verdict.case === 'LOSS' ? 0 : adCost!;
      const deepest = list > 0 && v < 1 ? 1 - (group.cogs + threshold * group.orders) / (list * (1 - v)) : null;
      const deepestWhole = deepest === null ? null : Math.floor(Math.max(0, deepest) * 100) / 100;
      const neverPays = deepestWhole === null || deepestWhole <= 0;
      const weekly = perWeek(loss, days);
      const limitations: RecommendationLimitation[] = [...(input.variableRatio.known ? [] : [NOT_AFTER_FEES]), ...(verdict.case === 'BELOW_ADS' ? [ADS_ARE_BLENDED] : [])];
      const orders = group.orders;
      const title = verdict.case === 'LOSS' ? `${group.code} loses money on ${group.productName}` : `${group.code} leaves less than ads cost on ${group.productName}`;
      const what =
        verdict.case === 'LOSS'
          ? `Each ${group.productName} order with ${group.code} loses ${money(-verdict.perOrder, currency)} after product cost${input.variableRatio.known ? ', shipping, fees and returns' : ''}, before any ad spend. ${orders} orders in ${days} days.`
          : `Each ${group.productName} order with ${group.code} leaves ${money(verdict.perOrder, currency)} after costs, less than the ${money(adCost!, currency)} the store spends on ads per order. ${orders} orders in ${days} days.`;
      const action = neverPays
        ? `Stop offering ${group.code} on ${group.productName}: no discount level keeps the sale above ${verdict.case === 'LOSS' ? 'zero' : `${money(adCost!, currency)} an order`}. It lost ${money(loss, currency)} over ${days} days.`
        : `Lower ${group.code} on ${group.productName} from ${depth !== null ? pct(depth) : 'its current level'} to at most ${pct(deepestWhole!)}, the deepest discount that keeps each order ${verdict.case === 'LOSS' ? 'above zero' : `above the ${money(adCost!, currency)} ads cost per order`}.`;
      const basis =
        verdict.case === 'LOSS'
          ? `Over ${days} days, ${orders} orders with ${group.code} on this product brought ${money(group.revenue, currency)} in net revenue against ${money(group.cogs, currency)} of product cost${input.variableRatio.known ? ` and ${pct(v)} of revenue in shipping, fees and returns` : ''}; the loss is scaled to a week.`
          : `Over ${days} days the ${orders} orders left ${money(verdict.perOrder, currency)} each; ads cost ${money(adCost!, currency)} per order across the store. The shortfall is scaled to a week.`;
      return {
        ruleId: 'margin_discount_below_break_even',
        ruleVersion: DISCOUNT_RULE_VERSION,
        category: 'COMMERCE_HEALTH' as const,
        severity: verdict.case === 'LOSS' ? ('HIGH' as const) : ('MEDIUM' as const),
        entityType: 'PRODUCT' as const,
        entityId: null,
        externalEntityId: `${group.code}:${group.productId}`,
        entityName: group.productName,
        attributionPrecision: 'SHOPIFY_COMMERCE' as const,
        title,
        summary: what,
        suggestedAction: action,
        impactScore: Math.min(1, 0.3 + (weekly / Math.max(1, group.revenue * 7 / days)) * 2),
        confidenceScore: input.variableRatio.known ? 0.85 : 0.65,
        urgencyScore: verdict.case === 'LOSS' ? 0.8 : 0.5,
        evidenceQuality: input.variableRatio.known ? ('HIGH' as const) : ('MEDIUM' as const),
        limitations,
        observationStart: new Date(`${input.range.from}T00:00:00.000Z`),
        observationEnd: new Date(`${input.range.to}T23:59:59.999Z`),
        comparisonStart: null,
        comparisonEnd: null,
        evidence: {
          source: 'SHOPIFY_ORDERS',
          currency,
          orders,
          units: group.units,
          netRevenue: round(group.revenue),
          cost: round(group.cogs),
          discounts: round(group.discount),
          discountRate: depth === null ? null : round(depth, 3),
          contributionPerOrder: round(verdict.perOrder),
          ...(verdict.case === 'BELOW_ADS' ? { adCostPerOrder: round(adCost!) } : {}),
        },
        decision: {
          action: 'HOLD' as const,
          target: { type: 'PRODUCT', id: group.productId, name: group.productName },
          change: depth !== null ? changeOf({ metric: `${group.code} discount`, from: round(depth, 3), to: neverPays ? 0 : deepestWhole, unit: 'RATIO' }) : null,
          moneyAtStake: moneyRange({ low: weekly, expected: weekly, high: weekly, currency, horizonDays: 7, partial: !input.variableRatio.known, basis }),
          because: [{ domain: 'MARGIN' as const, summary: what, evidenceKeys: ['netRevenue', 'cost', 'discounts', 'contributionPerOrder'] }],
          reviewAfterDays: 14,
        },
      };
    });

  // A code used a lot on products whose cost is unknown cannot be judged. Say what to fill in instead of staying silent.
  const unknown = [...costsUnknown.entries()].sort((a, b) => b[1].orders - a[1].orders).slice(0, MAX_DISCOUNT_FINDINGS);
  for (const [code, entry] of unknown) {
    const products = [...entry.products].slice(0, 3).join(', ');
    drafts.push({
      ruleId: 'margin_discount_costs_unknown',
      ruleVersion: DISCOUNT_RULE_VERSION,
      category: 'COMMERCE_HEALTH' as const,
      severity: 'MEDIUM',
      entityType: 'STORE',
      entityId: null,
      externalEntityId: code,
      entityName: code,
      attributionPrecision: 'SHOPIFY_COMMERCE',
      title: `${code} cannot be checked until product costs are filled in`,
      summary: `${code} was used on ${entry.orders} orders in ${days} days, but the product cost is missing for ${[...entry.products].length === 1 ? products : `${entry.products.size} products, including ${products}`}, so Metrico cannot tell whether it loses money.`,
      suggestedAction: `Fill in the product cost for ${products}. Metrico can then tell you whether ${code} loses money.`,
      impactScore: 0.3,
      confidenceScore: 0.9,
      urgencyScore: 0.3,
      evidenceQuality: 'MEDIUM',
      limitations: [],
      observationStart: new Date(`${input.range.from}T00:00:00.000Z`),
      observationEnd: new Date(`${input.range.to}T23:59:59.999Z`),
      comparisonStart: null,
      comparisonEnd: null,
      evidence: { source: 'SHOPIFY_ORDERS', orders: entry.orders },
      decision: {
        action: 'FILL_COSTS',
        target: { type: 'STORE', id: null, name: code },
        moneyAtStake: unknownMoney(`${code} cannot be judged until the missing product costs are filled in.`),
        because: [{ domain: 'MARGIN', summary: `Product cost is missing for ${products}.`, evidenceKeys: ['orders'] }],
        blockedBy: [{ code: 'PRODUCT_COST_MISSING', message: `Product cost is missing for ${products}.` }],
        reviewAfterDays: 14,
      },
    });
  }
  return drafts;
}
