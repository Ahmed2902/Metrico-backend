/**
 * Stock read together with ad spend (AHM-258, project 12). Pure: campaign results, where each campaign's spend goes by product, and
 * each product's stock go in; decision drafts come out. Advice only: Metrico never changes a budget or places an order.
 *
 *   stock_ads_run_out_before_restock   CUT    a campaign's spend lands on products that run out before a reorder could arrive
 *   stock_ads_scale_blocked            HOLD   a campaign has headroom to grow, but the extra orders would empty a product it sells
 *   stock_ads_stock_unknown            HOLD   a campaign has headroom, but a product it sells has no trusted stock or pace
 *   stock_ads_wrong_product_pushed     HOLD   a campaign leads with a product about to run out while another it sells has stock and earns more
 *   stock_ads_overstock_push           SCALE  a product with a lot of slow-moving stock has no ads at all
 *
 * Every decision is on one target, so the decision precedence keeps one per target: a campaign that would be held or cut for stock
 * never also carries a SCALE, and the two stock rules on one campaign never both show. A number that cannot be worked out stays
 * Unknown; the amount at stake is Unknown whenever one of its inputs is, and Partial when an input is only an assumption.
 */
import { wholeUnits } from '../../lib/suggested-units.js';
import type { CampaignDecisionInput, DecisionWindow } from '../ads/index.js';
import type { CampaignProductSpend } from '../ads/index.js';
import type { ProductStock, SlowStock } from '../inventory/index.js';
import { changeOf, moneyRange, unknownMoney, type DecisionBecause, type DecisionDraft, type RecommendationDraft, type RecommendationLimitation } from '../intelligence/index.js';

export const STOCK_ADS_RULE_VERSION = '1';

/** Tunables in one place. Agreed with the merchant on 2026-12-09 for project 12. */
export const STOCK_ADS_CONFIG = {
  /** A product must take at least this share of a campaign's spend before its stock decides anything about the campaign. */
  minProductSpendShare: 0.25,
  /** A product counts as one the campaign sells (for comparing against the one it leads with) from this share of its spend. */
  soldProductSpendShare: 0.1,
  /** Units in one order. Metrico does not read units per credited order yet, so one is assumed and the amount is Partial. */
  unitsPerOrder: 1,
  /** The most of a campaign's budget a stock cut suggests removing (the same cap as every other cut). */
  maxCutShare: 0.5,
  /** The smallest cut worth suggesting. */
  minCutShare: 0.1,
  /** This much of the campaign's spend with no product mapped lowers confidence and makes the amount Partial. */
  unmappedSpendShare: 0.2,
  /** A "wrong product" needs the other product to have at least this many times the lead time plus buffer in cover. */
  healthyCoverMultiple: 2,
  /** A "wrong product" needs the lead product to take at least this share of the campaign's spend. */
  leadProductSpendShare: 0.5,
  /** Overstock push: slow-moving stock worth at least this share of the biggest slow-moving pile is considered (at most this many products). */
  overstockMaxProducts: 3,
  /** Overstock push: the share of units with a known cost needed before the stock value is trusted. */
  minCostCoverage: 0.8,
  reviewAfterDays: 7,
} as const;

export interface StockAdsCampaign {
  campaign: CampaignDecisionInput;
  /** The budget raise the ad rules would suggest (a share, 0.2 = 20%), or null when the campaign is not a SCALE candidate. */
  raiseShare: number | null;
  /** Where the campaign's spend in the current week went, by product. Null when the campaign has no ads. */
  spend: CampaignProductSpend | null;
}

export interface StockAdsInput {
  window: DecisionWindow;
  storeCurrency: string;
  campaigns: readonly StockAdsCampaign[];
  products: ReadonlyMap<string, ProductStock>;
  /** Products holding slow-moving stock, biggest value first. */
  slow: readonly SlowStock[];
  /** Products that had any ad spend in the current week, whichever campaign it came from. */
  advertisedProductIds: ReadonlySet<string>;
  /** The merchant's slow-moving threshold in days, for the wording. */
  slowMovingDays?: number;
}

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const money = (value: number, currency: string) => `${Math.round(value).toLocaleString('en-US')} ${currency}`;

interface MappedProduct {
  productId: string;
  share: number;
  /** Spend on this product over the week, in the campaign's currency. */
  spend: number;
  stock: ProductStock | undefined;
}

function mappedProducts(entry: StockAdsCampaign, products: ReadonlyMap<string, ProductStock>): { rows: MappedProduct[]; unmappedShare: number } | null {
  const spend = entry.spend;
  if (!spend || spend.totalSpend <= 0) return null;
  const rows = spend.products
    .map((p) => ({ productId: p.productId, share: p.spend / spend.totalSpend, spend: p.spend, stock: products.get(p.productId) }))
    .filter((p) => p.share >= STOCK_ADS_CONFIG.soldProductSpendShare)
    .sort((a, b) => b.share - a.share);
  if (rows.length === 0) return null;
  return { rows, unmappedShare: spend.unmappedSpend / spend.totalSpend };
}

type Mapped = { rows: MappedProduct[]; unmappedShare: number };
/** The products that take enough of the campaign's spend for their stock to decide anything about it. */
const material = (mapped: Mapped): Mapped => ({ ...mapped, rows: mapped.rows.filter((p) => p.share >= STOCK_ADS_CONFIG.minProductSpendShare) });

function baseDraft(entry: StockAdsCampaign, window: DecisionWindow, unmappedShare: number, extra: RecommendationLimitation[] = []) {
  const limitations: RecommendationLimitation[] = [...extra];
  if (unmappedShare >= STOCK_ADS_CONFIG.unmappedSpendShare) {
    limitations.push({ code: 'UNMAPPED_SPEND', message: `${Math.round(unmappedShare * 100)}% of this campaign's spend goes to ads with no confirmed product, so the stock it affects may be larger than shown. Confirm which products its ads sell.` });
  }
  return {
    ruleVersion: STOCK_ADS_RULE_VERSION,
    category: 'INVENTORY_SPEND_CONFLICT' as const,
    entityType: 'CAMPAIGN' as const,
    entityId: entry.campaign.id,
    externalEntityId: entry.campaign.providerEntityId,
    entityName: entry.campaign.name,
    attributionPrecision: 'EXACT_PRODUCT' as const,
    observationStart: window.currentStart,
    observationEnd: window.currentEnd,
    comparisonStart: null,
    comparisonEnd: null,
    limitations,
  };
}

const leadLimitation = (stock: ProductStock): RecommendationLimitation[] =>
  stock.leadTimeConfirmed ? [] : [{ code: 'LEAD_TIME_NOT_CONFIRMED', message: 'The lead time and safety buffer are Metrico starting values. Save your supplier lead time so this is measured against your real one.' }];

const confidenceOf = (entry: StockAdsCampaign, stock: ProductStock, unmappedShare: number) =>
  Math.max(0.4, 0.8 - (stock.leadTimeConfirmed ? 0 : 0.1) - (stock.confidence === 'MEDIUM' ? 0.05 : 0) - (unmappedShare >= STOCK_ADS_CONFIG.unmappedSpendShare ? 0.1 : 0) - (entry.campaign.breakEven.state === 'PARTIAL' ? 0.05 : 0));

const stockBecause = (text: string): DecisionBecause => ({ domain: 'STOCK', summary: text, evidenceKeys: ['stock.available', 'stock.daysOfCover', 'stock.leadTimeDays', 'stock.unitsPerDay'] });
const adsBecause = (text: string): DecisionBecause => ({ domain: 'ADS', summary: text, evidenceKeys: ['ads.weekSpend', 'ads.productSpendShare'] });

function stockEvidence(entry: StockAdsCampaign, product: MappedProduct, stock: ProductStock) {
  return {
    source: 'METRICO_STOCK_PLUS_ADS',
    currency: entry.campaign.storeCurrency,
    ads: { weekSpend: round(entry.campaign.current.spend), productSpendShare: round(product.share), mappedProductCount: entry.spend?.products.length ?? 0 },
    stock: {
      product: stock.title,
      available: stock.available,
      incoming: stock.incoming,
      unitsPerDay: stock.unitsPerDay,
      daysOfCover: stock.daysOfCover,
      leadTimeDays: stock.leadTimeDays,
      safetyBufferDays: stock.safetyBufferDays,
      leadTimeConfirmed: stock.leadTimeConfirmed,
      ...(stock.unitContribution !== null ? { unitContribution: stock.unitContribution } : {}),
    },
  };
}

/** A product with nothing left to sell, in the words a sentence needs. Null while it still has stock. */
const soldOutText = (stock: ProductStock): string | null => (stock.daysOfCover !== 0 ? null : (stock.available ?? 0) <= 0 ? 'is sold out' : 'is sold out in the variants that sell most');

/** Run out before restock: spend that lands on products with no stock left by the time a reorder could arrive. */
function runOutDraft(entry: StockAdsCampaign, window: DecisionWindow, mapped: { rows: MappedProduct[]; unmappedShare: number }): RecommendationDraft | null {
  const c = entry.campaign;
  if (c.currency !== c.storeCurrency || c.current.spend <= 0) return null;
  const daily = c.current.spend / 7;
  const hit = mapped.rows.filter((p) => p.stock?.state === 'KNOWN' && p.stock.stockOutBeforeRestock && p.stock.daysOfCover !== null && p.stock.leadTimeDays !== null && p.stock.constrained !== null);
  if (hit.length === 0) return null;
  const rows = hit.map((p) => {
    const stock = p.stock!;
    const cover = stock.daysOfCover!;
    const lead = stock.leadTimeDays!;
    const empty = Math.max(0, lead - cover);
    return { p, stock, cover, lead, empty, wasted: daily * p.share * empty, needed: p.share * clamp01(1 - cover / lead) };
  });
  const lead = rows.reduce((best, r) => (r.cover < best.cover ? r : best));
  const wasted = rows.reduce((sum, r) => sum + r.wasted, 0);
  const needed = rows.reduce((sum, r) => sum + r.needed, 0);
  const cut = Math.min(STOCK_ADS_CONFIG.maxCutShare, Math.max(STOCK_ADS_CONFIG.minCutShare, Math.ceil(needed * 20) / 20));
  const recoverable = needed > 0 ? Math.min(1, cut / needed) : 1;
  const unconfirmed = rows.some((r) => !r.stock.leadTimeConfirmed);
  const partial = unconfirmed || mapped.unmappedShare >= STOCK_ADS_CONFIG.unmappedSpendShare;
  const units = rows.reduce((sum, r) => sum + (r.stock.constrained?.unitsToOrder ?? 0), 0);
  const names = rows.map((r) => r.stock.title).join(', ');
  const gone = soldOutText(lead.stock);
  const budget = c.budget.amount !== null && c.budget.amount > 0 && /DAILY/i.test(c.budget.mode ?? 'DAILY') ? c.budget.amount : null;
  const change = budget !== null ? changeOf({ metric: 'Daily budget', from: budget, to: round(budget * (1 - cut)), unit: 'CURRENCY', currency: c.storeCurrency }) : changeOf({ metric: 'Ad spend', from: 100, to: Math.round((1 - cut) * 100), unit: 'NUMBER' });
  const target = budget !== null ? `the daily budget on "${c.name}" from ${change.from} to ${change.to} ${c.storeCurrency}` : `spend on "${c.name}" by ${Math.round(cut * 100)}%`;
  const expected = round(wasted);
  const decision: DecisionDraft = {
    action: 'CUT',
    change,
    moneyAtStake:
      expected > 0
        ? moneyRange({
            low: round(wasted * recoverable),
            expected,
            high: expected,
            currency: c.storeCurrency,
            horizonDays: Math.max(1, Math.ceil(lead.lead)),
            partial,
            basis: `${money(daily, c.storeCurrency)} a day × each product's share of the spend × the days it would be empty before a reorder could arrive (${rows.map((r) => `${r.stock.title}: ${round(r.empty, 1)} days`).join('; ')}). The low end is what the suggested cut recovers. Assumes spend stays at last week's pace${unconfirmed ? '; the lead time is a Metrico starting value, not yours' : ''}${mapped.unmappedShare >= STOCK_ADS_CONFIG.unmappedSpendShare ? '; part of the spend is not linked to a product' : ''}.`,
          })
        : unknownMoney('The stock lasts until a reorder could arrive, so no spend lands on an empty shelf unless the order is late.'),
    because: [
      stockBecause(gone ? `${lead.stock.title} ${gone}. It sold ${lead.stock.unitsPerDay} a day, and a reorder takes ${lead.lead} days to arrive.` : `${lead.stock.title} has ${lead.stock.available} units, about ${lead.cover} days at ${lead.stock.unitsPerDay} a day, and a reorder takes ${lead.lead} days to arrive.`),
      adsBecause(`${Math.round(lead.p.share * 100)}% of this campaign's ${money(c.current.spend, c.storeCurrency)} weekly spend goes to ${lead.stock.title}.`),
    ],
    blockedBy: [],
    reviewAfterDays: STOCK_ADS_CONFIG.reviewAfterDays,
  };
  return {
    ...baseDraft(entry, window, mapped.unmappedShare, leadLimitation(lead.stock)),
    ruleId: 'stock_ads_run_out_before_restock',
    severity: lead.cover <= 3 ? 'CRITICAL' : 'HIGH',
    title: gone ? `${c.name} is spending on a product that is sold out` : `${c.name} is spending on products that will run out`,
    summary: gone
      ? `${lead.stock.title} ${gone} and a reorder takes ${lead.lead} days to arrive, while "${c.name}" spends ${money(c.current.spend, c.storeCurrency)} a week, ${Math.round(lead.p.share * 100)}% of it on ${lead.stock.title}.`
      : `${names} will run out in about ${round(lead.cover, 1)} days, before a reorder could arrive (${lead.lead} days), while "${c.name}" spends ${money(c.current.spend, c.storeCurrency)} a week, ${Math.round(rows.reduce((s, r) => s + r.p.share, 0) * 100)}% of it on them.`,
    suggestedAction: `Lower ${target} (down ${Math.round(cut * 100)}%) until the stock arrives, and ${units > 0 ? `order ${units} units of ${names} today` : `make sure the stock already ordered arrives in time`}. ${gone ? 'Until then the ads send shoppers to an empty shelf.' : `After about ${round(lead.cover, 1)} days the ads would send shoppers to an empty shelf.`}`,
    impactScore: clamp01(0.5 + (c.spendShare ?? 0)),
    confidenceScore: confidenceOf(entry, lead.stock, mapped.unmappedShare),
    urgencyScore: lead.cover <= 3 ? 0.95 : 0.8,
    evidenceQuality: lead.stock.confidence === 'HIGH' && lead.stock.leadTimeConfirmed ? 'HIGH' : 'MEDIUM',
    evidence: { ...stockEvidence(entry, lead.p, lead.stock), unitsToOrder: units, cutShare: cut, productsAtRisk: rows.length },
    decision,
  };
}

/** Scale blocked: the campaign has headroom, but the extra orders a bigger budget brings would use the stock up. */
function scaleBlockedDraft(entry: StockAdsCampaign, window: DecisionWindow, mapped: { rows: MappedProduct[]; unmappedShare: number }): RecommendationDraft | null {
  const c = entry.campaign;
  const raise = entry.raiseShare;
  if (raise === null || c.currency !== c.storeCurrency) return null;
  const orders = c.current.attributed.orders;
  if (orders === null || orders <= 0 || c.current.spend <= 0) return null;
  const daily = c.current.spend / 7;
  const costPerOrder = c.current.spend / orders;
  const extraOrdersPerDay = (daily * raise) / costPerOrder;
  const rows = mapped.rows.flatMap((p) => {
    const stock = p.stock;
    if (!stock || stock.state !== 'KNOWN' || stock.unitsPerDay === null || stock.available === null || stock.leadTimeDays === null || stock.safetyBufferDays === null) return [];
    const extraUnits = extraOrdersPerDay * p.share * STOCK_ADS_CONFIG.unitsPerOrder;
    const pace = stock.unitsPerDay + extraUnits;
    const cover = pace > 0 ? stock.available / pace : Infinity;
    // Blocked only when the extra orders would use the stock up before an order placed today could arrive.
    if (cover >= stock.leadTimeDays) return [];
    const need = stock.leadTimeDays + stock.safetyBufferDays;
    const empty = Math.max(0, stock.leadTimeDays - cover);
    const toOrder = Math.max(1, wholeUnits(pace * need) - (stock.available + (stock.incoming ?? 0)));
    return [{ p, stock, extraUnits, pace, cover: round(cover, 1), empty, toOrder, now: stock.daysOfCover }];
  });
  if (rows.length === 0) return null;
  const tight = rows.reduce((best, r) => (r.cover < best.cover ? r : best));
  const emptyDays = rows.reduce((sum, r) => sum + r.empty * r.p.share, 0);
  const extraDaily = daily * raise;
  const unconfirmed = rows.some((r) => !r.stock.leadTimeConfirmed);
  const wasted = rows.reduce((sum, r) => sum + extraDaily * r.p.share * r.empty, 0);
  const units = rows.reduce((sum, r) => sum + r.toOrder, 0);
  const names = rows.map((r) => r.stock.title).join(', ');
  const decision: DecisionDraft = {
    action: 'HOLD',
    change: changeOf({ metric: 'Units to order', from: 0, to: units, unit: 'UNITS' }),
    moneyAtStake:
      wasted > 0
        ? moneyRange({
            low: round(wasted * 0.5),
            expected: round(wasted),
            high: round(wasted),
            currency: c.storeCurrency,
            horizonDays: Math.max(1, Math.ceil(tight.stock.leadTimeDays!)),
            partial: true,
            basis: `The extra ${money(extraDaily, c.storeCurrency)} a day the raise adds × each product's share × the days it would be empty before a reorder could arrive (${rows.map((r) => `${r.stock.title}: ${round(r.empty, 1)} days`).join('; ')}). Assumes ${STOCK_ADS_CONFIG.unitsPerOrder} unit per order, which Metrico does not measure yet, so the low end is half${unconfirmed ? '; the lead time is a Metrico starting value, not yours' : ''}.`,
          })
        : unknownMoney('With the extra orders the stock still lasts until a reorder could arrive, so money is lost only if the order is late.'),
    because: [
      stockBecause(`${tight.stock.title}: ${tight.stock.available} units last about ${tight.cover} days at the pace a ${Math.round(raise * 100)}% raise brings (${round(tight.pace, 1)} a day), and a reorder takes ${tight.stock.leadTimeDays} days plus ${tight.stock.safetyBufferDays} days of buffer.`),
      adsBecause(`${c.name} returned above break-even in both weeks; a ${Math.round(raise * 100)}% raise adds about ${round(extraOrdersPerDay, 1)} orders a day.`),
    ],
    blockedBy: [{ code: 'STOCK_WOULD_RUN_OUT', message: `The extra orders would use up ${names} before a reorder could arrive. Order first, then raise the budget.` }],
    reviewAfterDays: STOCK_ADS_CONFIG.reviewAfterDays,
  };
  return {
    ...baseDraft(entry, window, mapped.unmappedShare, [...leadLimitation(tight.stock), { code: 'UNITS_PER_ORDER_ASSUMED', message: `Extra orders are turned into units at ${STOCK_ADS_CONFIG.unitsPerOrder} unit per order, because Metrico does not measure units per credited order yet.` }]),
    ruleId: 'stock_ads_scale_blocked',
    severity: emptyDays > 0 ? 'HIGH' : 'MEDIUM',
    title: `Hold off raising ${c.name} until you restock`,
    summary: `${c.name} has room to grow, but a ${Math.round(raise * 100)}% raise would bring about ${round(extraOrdersPerDay, 1)} more orders a day, and ${names} would last only about ${tight.cover} days, less than the ${tight.stock.leadTimeDays} days a reorder takes to arrive.`,
    suggestedAction: `Do not raise the budget on "${c.name}" yet. Order at least ${units} units of ${names} first, then raise it by ${Math.round(raise * 100)}% once the order is on its way.`,
    impactScore: clamp01(0.4 + (c.spendShare ?? 0)),
    confidenceScore: confidenceOf(entry, tight.stock, mapped.unmappedShare),
    urgencyScore: 0.6,
    evidenceQuality: tight.stock.confidence === 'HIGH' && tight.stock.leadTimeConfirmed ? 'HIGH' : 'MEDIUM',
    evidence: { ...stockEvidence(entry, tight.p, tight.stock), raiseShare: raise, extraOrdersPerDay: round(extraOrdersPerDay, 2), effectiveUnitsPerDay: round(tight.pace, 2), effectiveDaysOfCover: tight.cover, unitsToOrder: units },
    decision,
  };
}

/** Stock unknown: the campaign could grow, but a product it sells has no trusted stock, so nobody can say whether the orders can be filled. */
function stockUnknownDraft(entry: StockAdsCampaign, window: DecisionWindow, mapped: { rows: MappedProduct[]; unmappedShare: number }): RecommendationDraft | null {
  const c = entry.campaign;
  if (entry.raiseShare === null) return null;
  const unknown = mapped.rows.filter((p) => !p.stock || p.stock.state !== 'KNOWN');
  if (unknown.length === 0) return null;
  const first = unknown[0]!;
  const reasons = unknown.map((p) => `${p.stock?.title ?? 'A product'}: ${p.stock?.reason ?? 'Metrico has no stock or sales pace for it.'}`);
  return {
    ...baseDraft(entry, window, mapped.unmappedShare),
    ruleId: 'stock_ads_stock_unknown',
    severity: 'LOW',
    title: `Check stock before raising ${c.name}`,
    summary: `${c.name} returned above break-even, but Metrico cannot tell whether ${unknown.map((p) => p.stock?.title ?? 'its product').join(', ')} has the stock and lead time for more orders. ${reasons.join(' ')}`,
    suggestedAction: `Track stock for ${unknown.map((p) => p.stock?.title ?? 'the product').join(', ')} and save its supplier lead time, then Metrico can say whether to raise "${c.name}". Do not raise it before you have checked the stock by hand.`,
    impactScore: clamp01(0.25 + (c.spendShare ?? 0) / 2),
    confidenceScore: 0.7,
    urgencyScore: 0.3,
    evidenceQuality: 'MEDIUM',
    evidence: { source: 'METRICO_STOCK_PLUS_ADS', currency: c.storeCurrency, ads: { weekSpend: round(c.current.spend), productSpendShare: round(first.share) }, stockUnknownProducts: unknown.length },
    decision: {
      action: 'HOLD',
      moneyAtStake: unknownMoney('The amount depends on stock and lead time, which are not known for this product yet.'),
      because: [{ domain: 'STOCK', summary: reasons.join(' '), evidenceKeys: ['stockUnknownProducts'] }, adsBecause(`${c.name} returned above break-even, so it would normally be raised.`)],
      blockedBy: unknown.map((p) => ({ code: 'STOCK_NOT_KNOWN', message: `${p.stock?.title ?? 'A product'}: ${p.stock?.reason ?? 'no stock or sales pace is known.'}` })),
      reviewAfterDays: STOCK_ADS_CONFIG.reviewAfterDays,
    },
  };
}

/** Wrong product pushed: the campaign leads with a product that is about to run out while another it sells has stock and earns more per unit. */
function wrongProductDraft(entry: StockAdsCampaign, window: DecisionWindow, mapped: { rows: MappedProduct[]; unmappedShare: number }): RecommendationDraft | null {
  const c = entry.campaign;
  if (c.currency !== c.storeCurrency || c.current.spend <= 0) return null;
  const leadRow = mapped.rows[0]!;
  const lead = leadRow.stock;
  if (leadRow.share < STOCK_ADS_CONFIG.leadProductSpendShare || !lead || lead.state !== 'KNOWN' || !lead.atRisk || lead.unitContribution === null || lead.leadTimeDays === null || lead.safetyBufferDays === null) return null;
  const need = (lead.leadTimeDays + lead.safetyBufferDays) * STOCK_ADS_CONFIG.healthyCoverMultiple;
  const better = mapped.rows.slice(1).find((p) => p.stock?.state === 'KNOWN' && !p.stock.atRisk && p.stock.unitContribution !== null && p.stock.unitContribution > lead.unitContribution! && p.stock.daysOfCover !== null && p.stock.daysOfCover >= need);
  if (!better?.stock) return null;
  const other = better.stock;
  return {
    ...baseDraft(entry, window, mapped.unmappedShare, leadLimitation(lead)),
    ruleId: 'stock_ads_wrong_product_pushed',
    severity: 'MEDIUM',
    entityType: 'PRODUCT',
    entityId: lead.productId,
    externalEntityId: null,
    entityName: lead.title,
    title: `"${c.name}" leads with ${lead.title}, which ${soldOutText(lead) ?? 'is about to run out'}`,
    summary: `${Math.round(leadRow.share * 100)}% of "${c.name}" spend goes to ${lead.title}, which ${soldOutText(lead) ?? `has about ${lead.daysOfCover} days of stock`}. ${other.title}, also sold by this campaign, has about ${other.daysOfCover} days and leaves ${other.unitContribution} ${c.storeCurrency} a unit against ${lead.unitContribution}.`,
    suggestedAction: `Change which product "${c.name}" leads with: point its best ads at ${other.title} until ${lead.title} is back in stock.${lead.constrained?.unitsToOrder ? ` Order ${lead.constrained.unitsToOrder} units of ${lead.title}.` : ''}`,
    impactScore: clamp01(0.3 + leadRow.share / 3),
    confidenceScore: confidenceOf(entry, lead, mapped.unmappedShare),
    urgencyScore: 0.5,
    evidenceQuality: lead.leadTimeConfirmed && lead.confidence === 'HIGH' ? 'HIGH' : 'MEDIUM',
    evidence: {
      source: 'METRICO_STOCK_PLUS_ADS',
      currency: c.storeCurrency,
      ads: { weekSpend: round(c.current.spend), productSpendShare: round(leadRow.share), campaign: c.name },
      stock: { product: lead.title, daysOfCover: lead.daysOfCover, unitContribution: lead.unitContribution },
      alternative: { product: other.title, daysOfCover: other.daysOfCover, unitContribution: other.unitContribution },
    },
    decision: {
      action: 'HOLD',
      moneyAtStake: unknownMoney(`What ${other.title} would earn depends on how its shoppers convert, which Metrico does not guess.`),
      because: [
        stockBecause(soldOutText(lead) ? `${lead.title} ${soldOutText(lead)}, and a reorder takes ${lead.leadTimeDays} days to arrive.` : `${lead.title} has about ${lead.daysOfCover} days of stock against a ${lead.leadTimeDays}-day lead time.`),
        adsBecause(`${Math.round(leadRow.share * 100)}% of the campaign's spend goes to ${lead.title}.`),
        { domain: 'MARGIN', summary: `${other.title} leaves ${other.unitContribution} ${c.storeCurrency} a unit after product cost; ${lead.title} leaves ${lead.unitContribution}.`, evidenceKeys: ['stock.unitContribution', 'alternative.unitContribution'] },
      ],
      blockedBy: [],
      reviewAfterDays: STOCK_ADS_CONFIG.reviewAfterDays,
    },
  };
}

/** Overstock push: the cash is sitting in stock that ads are not trying to sell. */
function overstockDrafts(input: StockAdsInput): RecommendationDraft[] {
  const out: RecommendationDraft[] = [];
  for (const slow of input.slow.slice(0, STOCK_ADS_CONFIG.overstockMaxProducts)) {
    if (input.advertisedProductIds.has(slow.productId)) continue;
    if (slow.costCoverage === null || slow.costCoverage < STOCK_ADS_CONFIG.minCostCoverage) continue;
    const stock = input.products.get(slow.productId);
    if (!stock || stock.unitContribution === null || stock.unitContribution <= 0) continue;
    const partial = slow.costCoverage < 1;
    const days = input.slowMovingDays ?? 60;
    out.push({
      ruleVersion: STOCK_ADS_RULE_VERSION,
      ruleId: 'stock_ads_overstock_push',
      category: 'INVENTORY_SPEND_CONFLICT',
      severity: 'LOW',
      entityType: 'PRODUCT',
      entityId: slow.productId,
      externalEntityId: null,
      entityName: slow.title,
      title: `${slow.title} has stock sitting still and no ads`,
      summary: `${slow.units} units of ${slow.title} (${money(slow.value, slow.currency)} at cost) are slow-moving, with more than ${days} days of cover or no recent sales, and no ad spend went to it in the last 7 days. Each unit leaves ${stock.unitContribution} ${slow.currency} after product cost.`,
      suggestedAction: `Try a small test budget on ${slow.title}: a single ad set for a week. It pays for itself only if it returns more than 1 ÷ its margin after the other costs, which the Ads screen works out for you once a campaign is linked to it. Skip this if the stock is seasonal.`,
      impactScore: clamp01(0.25 + Math.min(0.3, slow.value / 20_000)),
      confidenceScore: partial ? 0.6 : 0.7,
      urgencyScore: 0.25,
      evidenceQuality: partial ? 'MEDIUM' : 'HIGH',
      attributionPrecision: 'EXACT_PRODUCT',
      limitations: [
        ...(partial ? [{ code: 'COST_COVERAGE_PARTIAL', message: `Only ${Math.round(slow.costCoverage * 100)}% of this product's units have a known cost, so the value is the known part.` }] : []),
        { code: 'AD_RETURN_NOT_GUARANTEED', message: 'Ads on slow stock may not return enough to pay for themselves. This is a test, not a forecast.' },
      ],
      observationStart: input.window.currentStart,
      observationEnd: input.window.currentEnd,
      comparisonStart: null,
      comparisonEnd: null,
      evidence: { source: 'METRICO_STOCK_PLUS_ADS', currency: slow.currency, slowMovingValue: round(slow.value), slowMovingUnits: slow.units, unitContribution: stock.unitContribution, costCoverage: round(slow.costCoverage), adSpendLast7Days: 0 },
      decision: {
        action: 'SCALE',
        change: changeOf({ metric: 'Ad spend on this product', from: 0, to: null, unit: 'CURRENCY', currency: slow.currency }),
        moneyAtStake: moneyRange({
          low: round(slow.value),
          expected: round(slow.value),
          high: round(slow.value),
          currency: slow.currency,
          horizonDays: days,
          partial,
          basis: `Cost of the ${slow.units} slow-moving units. It is cash tied up, not a loss, and an ad test frees only the part that sells.`,
        }),
        because: [
          stockBecause(`${slow.units} units are slow-moving (${money(slow.value, slow.currency)} at cost).`),
          adsBecause('No ad spend reached this product in the last 7 days.'),
          { domain: 'MARGIN', summary: `Each unit leaves ${stock.unitContribution} ${slow.currency} after product cost.`, evidenceKeys: ['unitContribution'] },
        ],
        blockedBy: [],
        reviewAfterDays: 14,
      },
    });
  }
  return out;
}

export function stockAdsDrafts(input: StockAdsInput): RecommendationDraft[] {
  const drafts: RecommendationDraft[] = [];
  for (const entry of input.campaigns) {
    const mapped = mappedProducts(entry, input.products);
    if (!mapped) continue;
    // A campaign about to spend on an empty shelf is cut; only a campaign that is not is judged for a blocked raise or unknown stock.
    const main = material(mapped);
    const runOut = runOutDraft(entry, input.window, main);
    if (runOut) drafts.push(runOut);
    else {
      const blocked = scaleBlockedDraft(entry, input.window, main);
      if (blocked) drafts.push(blocked);
      else {
        const unknown = stockUnknownDraft(entry, input.window, main);
        if (unknown) drafts.push(unknown);
      }
    }
    const wrong = wrongProductDraft(entry, input.window, mapped);
    if (wrong) drafts.push(wrong);
  }
  return [...drafts, ...overstockDrafts(input)];
}
