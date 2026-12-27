/**
 * Inventory findings (AHM-201, 07.6). Pure: forecast, valuation and mapped-spend facts go in, rule drafts come out.
 *
 * Every rule reads the same numbers the Inventory screens show (forecast 07.4, valuation 07.5, planning 07.3), and only
 * fires over enough evidence: a forecast that exists, sales history long enough (the forecast says so itself), enough units
 * sold to trust the pace, and a confidence that is not LOW. A missing number never becomes a guess, and a result with
 * a lead time that is only Metrico's starting value says so instead of sounding sure.
 *
 *   inventory_sold_out                  nothing left of a variant that was selling
 *   inventory_stockout_before_restock   stock runs out sooner than a reorder placed today could arrive
 *   inventory_reorder_now               position (available plus incoming) is at or below the reorder point, or will be within a few days
 *   inventory_ads_on_low_stock          mapped ad spend is running on a product whose stock is about to run out
 *   inventory_slow_moving_value         a large share of the stock's value will take a long time to sell
 */
import { addDateDays } from '../../lib/store-dates.js';
import { DEFAULT_COVER_DAYS } from '../../lib/suggested-units.js';
import { changeOf, moneyRange, unknownMoney, type DecisionDraft, type RecommendationDraft, type RecommendationLimitation } from '../intelligence/index.js';
import type { Forecast } from './forecast.model.js';
import { unitsText, unitsToOrder } from './order-advice.js';
import type { SeasonalEntry } from './demand.model.js';

export const INVENTORY_RULE_VERSION = '1';
/** Units sold in the 28-day window before a pace is trusted for a finding. */
export const MIN_UNITS_SOLD = 10;
/** An order due within this many days is said ahead, so it can be placed on time. */
export const ORDER_AHEAD_DAYS = 3;
/** Mapping confidence before mapped ad spend counts as the product's (the same bar as the product-ads screens). */
export const MIN_MAPPING_CONFIDENCE = 0.7;
/** The share of a product's recent units that must sit in at-risk variants before the product is called at risk. */
export const MIN_AT_RISK_UNIT_SHARE = 0.5;
/** Slow-moving stock must be at least this share of the stock value, over at least this many variants, with this share of units costed. */
export const MIN_SLOW_VALUE_SHARE = 0.25;
export const MIN_SLOW_VARIANTS = 3;
export const MIN_COST_COVERAGE = 0.8;

export interface ForecastFact {
  variantId: string;
  product: { id: string; title: string; status?: string };
  variant: { displayName: string | null; title: string | null };
  unitsLast28: number;
  forecast: Forecast;
  /** Shopify still takes orders for it with no stock left ("continue selling when out of stock"). */
  sellsWithoutStock?: boolean;
  /** What one unit leaves after its product cost (before shipping, fees and ads), in the store currency. Null when it has too few costed sales. */
  unitContribution?: { amount: number; currency: string } | null;
}

export interface ProductSpend {
  productId: string;
  spend: number | null;
  currency: string;
  mappingConfidence: number;
  merchantConfirmed: boolean;
  exactMappedAdCount: number;
  windowDays: number;
}

export interface SlowMovingFact {
  asOf: string;
  currency: string;
  slowMovingDays: number;
  totalValue: { amount: number | null; state: 'KNOWN' | 'PARTIAL' | 'UNKNOWN' };
  unitCoverage: number | null;
  slow: { variants: number; units: number; value: number; shareOfValue: number | null };
  /** The products holding the most slow-moving value, biggest first. */
  topProducts: Array<{ title: string; value: number }>;
}

export interface InventoryFindingInput {
  /** First and last day of the demand window (store-local dates). */
  window: { from: string; to: string };
  forecasts: readonly ForecastFact[];
  spend: readonly ProductSpend[];
  slowMoving: SlowMovingFact | null;
  /** The merchant's own calendar from the Business Brain. The pace is not changed by it; the order says that a season is ahead. */
  seasons?: readonly SeasonalEntry[];
}

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const day = (date: string, end = false) => new Date(`${date}T${end ? '23:59:59.999' : '00:00:00.000'}Z`);
const CONFIDENCE_SCORE = { HIGH: 0.9, MEDIUM: 0.75, LOW: 0.5 } as const;

/** True when the forecast is complete enough to raise a finding from: a real forecast, a pace over enough units, and a confidence above LOW. */
export function isEvidenceEnough(item: Pick<ForecastFact, 'unitsLast28' | 'forecast'>): boolean {
  const f = item.forecast;
  return f.state === 'FORECAST' && f.unitsPerDay !== null && f.unitsPerDay > 0 && f.stock !== null && f.confidence !== null && f.confidence.level !== 'LOW' && item.unitsLast28 >= MIN_UNITS_SOLD;
}

/** Nothing left of a variant that was selling: the same bar as a forecast, with the pace of the days it could be bought. */
export function isSoldOut(item: Pick<ForecastFact, 'unitsLast28' | 'forecast'>): boolean {
  return item.forecast.state === 'OUT_OF_STOCK' && isEvidenceEnough({ ...item, forecast: { ...item.forecast, state: 'FORECAST' } });
}

/** Units on ORDERED purchases, when they and not Shopify's incoming units are what counts as coming. 0 otherwise. */
const orderedBeyondIncoming = (f: Forecast) => ((f.onOrder?.ordered ?? 0) > (f.stock?.incoming ?? 0) ? f.onOrder!.ordered : 0);

const name = (item: ForecastFact) => {
  const variant = item.variant.displayName ?? item.variant.title;
  return variant && variant !== 'Default Title' && variant !== 'Default' ? `${item.product.title} (${variant})` : item.product.title;
};

function limitationsFor(f: Forecast): RecommendationLimitation[] {
  const out: RecommendationLimitation[] = [];
  if (!f.planning.merchantConfirmed) out.push({ code: 'LEAD_TIME_NOT_CONFIRMED', message: 'The lead time and safety buffer are Metrico starting values. Save your supplier lead time so this is measured against your real one.' });
  if (f.stock && f.stock.incoming > 0) out.push({ code: 'INCOMING_ARRIVAL_UNKNOWN', message: 'Shopify reports incoming units but not when they arrive, so the stock-out date counts only what is available now.' });
  if (f.velocityState === 'PARTIAL' || f.velocityState === 'STOCK_UNKNOWN') out.push({ code: 'STOCK_HISTORY_INCOMPLETE', message: f.reason ?? 'Stock history is incomplete, so the sales pace may include days the variant was out of stock.' });
  return out;
}

/** Ordered units are taken off the number to order, so the finding says they were counted. */
function alreadyOrdered(f: Forecast): RecommendationLimitation[] {
  const ordered = f.onOrder?.ordered ?? 0;
  return ordered > 0 ? [{ code: 'UNITS_ALREADY_ORDERED', message: `${unitsText(ordered)} already on purchases marked as ordered ${ordered === 1 ? 'is' : 'are'} counted as coming. Check when ${ordered === 1 ? 'it arrives' : 'they arrive'}.` }] : [];
}

/** A season of the merchant's calendar that this order has to last through. The pace is from normal days, so the merchant is told. */
function seasonAhead(f: Forecast, seasons: readonly SeasonalEntry[], today: string): RecommendationLimitation[] {
  const until = addDateDays(today, f.planning.leadTimeDays + f.planning.safetyBufferDays + DEFAULT_COVER_DAYS);
  const next = seasons.filter((s) => s.startDate > today && s.startDate <= until).sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
  return next ? [{ code: 'SEASON_AHEAD', message: `"${next.name}" starts on ${next.startDate}. The number to order uses the last 28 days, so order more if you expect to sell more then.` }] : [];
}

function variantEvidence(item: ForecastFact) {
  const f = item.forecast;
  return {
    stockAvailable: f.stock!.available,
    stockIncoming: f.stock!.incoming,
    ...(orderedBeyondIncoming(f) > 0 ? { unitsOrdered: orderedBeyondIncoming(f) } : {}),
    unitsPerDay: round(f.unitsPerDay!),
    unitsSold28: item.unitsLast28,
    daysOfCover: f.daysOfCover,
    stockOutDate: f.stockOutDate,
    reorderPoint: f.reorderPoint,
    daysUntilReorder: f.daysUntilReorder,
    leadTimeDays: f.planning.leadTimeDays,
    safetyBufferDays: f.planning.safetyBufferDays,
    forecastConfidence: f.confidence!.level,
    leadTimeConfirmed: f.planning.merchantConfirmed,
    ...(item.unitContribution ? { unitContribution: round(item.unitContribution.amount), currency: item.unitContribution.currency } : {}),
  };
}

/** The variants a rule can stand on, with the reason they are at risk. */
function atRisk(item: ForecastFact): 'STOCKOUT_BEFORE_RESTOCK' | 'REORDER_NOW' | null {
  if (!isEvidenceEnough(item)) return null;
  if (item.forecast.stockOutBeforeRestock === true) return 'STOCKOUT_BEFORE_RESTOCK';
  if (item.forecast.status === 'REORDER_NOW') return 'REORDER_NOW';
  return null;
}

/** Days a variant would sit empty if an order is placed `delayDays` from now: the order arrives after the lead time, stock lasts `daysOfCover`. */
export function daysOutOfStock(f: Forecast, delayDays: number): number {
  if (f.daysOfCover === null) return 0;
  return Math.max(0, round(delayDays + f.planning.leadTimeDays - f.daysOfCover));
}

/** Margin lost while a variant is empty: days out × units a day × what each unit leaves. Null when the unit margin is unknown. */
function marginAtRisk(item: ForecastFact, days: number): number | null {
  const margin = item.unitContribution;
  if (!margin || margin.amount <= 0 || item.forecast.unitsPerDay === null) return null;
  return round(days * item.forecast.unitsPerDay * margin.amount);
}

const MISSING_MARGIN = 'What one unit leaves after its product cost is not known yet (too few sales with a known cost), so the margin at risk cannot be worked out. Fill in the product cost.';

/** What to do, in words. Units already coming are never ordered again. */
function orderAction(item: ForecastFact, when: string): string {
  const f = item.forecast;
  const units = unitsToOrder(f);
  if (units > 0) return `Order ${unitsText(units)} of ${name(item)} ${when}.`;
  const planned = f.onOrder?.planned ?? 0;
  if (planned > 0) return `Place the planned order of ${unitsText(planned)} of ${name(item)} ${when}.`;
  const coming = unitsText(Math.max(f.stock!.incoming, f.onOrder?.ordered ?? 0));
  if (f.state === 'OUT_OF_STOCK') return `Ask your supplier when the ${coming} of ${name(item)} already coming will arrive.`;
  return `Confirm that the ${coming} of ${name(item)} already coming arrive before ${f.stockOutDate ?? 'the stock runs out'}.`;
}

function restockDecision(item: ForecastFact, delayDays: number, delayWording: string): DecisionDraft {
  const f = item.forecast;
  const days = daysOutOfStock(f, delayDays);
  const margin = marginAtRisk(item, days);
  const currency = item.unitContribution?.currency ?? null;
  const units = unitsToOrder(f) || (f.onOrder?.planned ?? 0);
  const lead = f.planning.leadTimeDays;
  const partial = !f.planning.merchantConfirmed;
  const money =
    margin !== null && currency !== null
      ? moneyRange({
          low: margin,
          expected: margin,
          high: margin,
          currency,
          horizonDays: Math.max(1, Math.ceil(delayDays + lead)),
          partial,
          basis: `${days} days empty (${delayWording}, ${lead}-day lead time, ${f.daysOfCover} days of cover) × ${round(f.unitsPerDay!)} units a day × ${round(item.unitContribution!.amount)} ${currency} left per unit after product cost. Assumes the missed orders do not come back later${partial ? '; the lead time is a Metrico starting value, not yours' : ''}.`,
        })
      : days === 0
        ? unknownMoney('At the current pace the stock lasts until a new order could arrive, so no sales are lost unless the order is late.')
        : unknownMoney(MISSING_MARGIN);
  return {
    action: 'RESTOCK',
    ...(units > 0 ? { change: changeOf({ metric: 'Units to order', from: 0, to: units, unit: 'UNITS' }) } : {}),
    moneyAtStake: money,
    because: [
      { domain: 'STOCK', summary: `${f.stock!.available} units cover ${f.daysOfCover} days at ${round(f.unitsPerDay!)} a day; a reorder takes ${lead} days to arrive.`, evidenceKeys: ['stockAvailable', 'daysOfCover', 'leadTimeDays', 'unitsPerDay'] },
      ...(item.unitContribution ? [{ domain: 'MARGIN' as const, summary: `Each unit leaves ${round(item.unitContribution.amount)} ${item.unitContribution.currency} after product cost.`, evidenceKeys: ['unitContribution'] }] : []),
    ],
    blockedBy: item.unitContribution ? [] : [{ code: 'UNIT_MARGIN_UNKNOWN', message: MISSING_MARGIN }],
    reviewAfterDays: 7,
  };
}

/** Hold ad spend on a product that is about to run out: the spend that would land on an empty shelf is what is at stake. */
function adsOnLowStockDecision(soonest: ForecastFact, spend: ProductSpend, variantsAtRisk: number, critical: boolean): DecisionDraft {
  const days = daysOutOfStock(soonest.forecast, 0);
  const daily = spend.spend! / spend.windowDays;
  const lead = soonest.forecast.planning.leadTimeDays;
  const money =
    critical && days > 0
      ? moneyRange({
          low: round(daily * days),
          expected: round(daily * days),
          high: round(daily * days),
          currency: spend.currency,
          horizonDays: Math.max(1, Math.ceil(lead)),
          partial: !spend.merchantConfirmed || !soonest.forecast.planning.merchantConfirmed,
          basis: `${round(daily)} ${spend.currency} a day of mapped ad spend × ${days} days the stock is gone before a reorder could arrive. Assumes spend stays at the last ${spend.windowDays} days' pace.`,
        })
      : unknownMoney('The stock lasts until a new order could arrive at the current pace, so ad spend is only wasted if the order is late.');
  return {
    action: 'HOLD',
    moneyAtStake: money,
    because: [
      { domain: 'STOCK', summary: soonest.forecast.state === 'OUT_OF_STOCK' ? 'It is sold out.' : `${variantsAtRisk} ${variantsAtRisk === 1 ? 'variant is' : 'variants are'} at or below the reorder point${critical ? ' and will run out before a reorder could arrive' : ''}.`, evidenceKeys: ['variantsAtRisk', 'daysOfCover', 'leadTimeDays'] },
      { domain: 'ADS', summary: `Ads mapped to this product spent ${round(spend.spend!)} ${spend.currency} in the last ${spend.windowDays} days.`, evidenceKeys: ['mappedSpend', 'mappedAdCount'] },
    ],
    reviewAfterDays: 7,
  };
}

/** Slow stock: the cost tied up is the amount. It is money sitting still, not a loss, and the basis says so. */
function slowMovingDecision(slow: SlowMovingFact, share: number): DecisionDraft {
  return {
    action: 'HOLD',
    moneyAtStake: moneyRange({
      low: round(slow.slow.value),
      expected: round(slow.slow.value),
      high: round(slow.slow.value),
      currency: slow.currency,
      horizonDays: slow.slowMovingDays,
      partial: slow.totalValue.state === 'PARTIAL',
      basis: `Cost of ${slow.slow.units} slow-moving units across ${slow.slow.variants} variants (${Math.round(share * 100)}% of the stock value). It is cash tied up, not a loss, unless the stock never sells.`,
    }),
    because: [{ domain: 'STOCK', summary: `${Math.round(share * 100)}% of the stock value has more than ${slow.slowMovingDays} days of cover or no sales in 28 days.`, evidenceKeys: ['slowMovingValue', 'slowMovingShareOfValue', 'slowMovingDays'] }],
    reviewAfterDays: 14,
  };
}

/** An order that is not due yet but will be within a few days. Said ahead: a short safety buffer would otherwise leave it to the last day. */
const dueSoon = (item: ForecastFact) => isEvidenceEnough(item) && item.forecast.status === 'REORDER_SOON' && item.forecast.daysUntilReorder !== null && item.forecast.daysUntilReorder <= ORDER_AHEAD_DAYS && unitsToOrder(item.forecast) > 0;

export function inventoryFindingDrafts(input: InventoryFindingInput): RecommendationDraft[] {
  // The window ends yesterday.
  const today = addDateDays(input.window.to, 1);
  const seasons = input.seasons ?? [];
  const drafts: RecommendationDraft[] = [];
  const observationStart = day(input.window.from);
  const observationEnd = day(input.window.to, true);
  const base = { ruleVersion: INVENTORY_RULE_VERSION, observationStart, observationEnd, comparisonStart: null, comparisonEnd: null, attributionPrecision: 'SHOPIFY_COMMERCE' as const };

  // 1 and 2. Per variant. A variant that will run out before a reorder could arrive gets that finding only: it already says "reorder now".
  for (const item of input.forecasts) {
    const risk = atRisk(item) ?? (dueSoon(item) ? 'REORDER_SOON' : null);
    if (!risk) continue;
    const f = item.forecast;
    const confidence = f.confidence!.level;
    if (risk === 'STOCKOUT_BEFORE_RESTOCK') {
      const urgent = f.daysOfCover !== null && f.daysOfCover <= 3;
      drafts.push({
        ...base,
        ruleId: 'inventory_stockout_before_restock',
        category: 'INVENTORY_RISK',
        severity: urgent ? 'CRITICAL' : 'HIGH',
        entityType: 'VARIANT',
        entityId: item.variantId,
        externalEntityId: null,
        entityName: name(item),
        title: 'Stock will run out before a new order could arrive',
        summary: `At ${round(f.unitsPerDay!)} units a day, the stock of ${f.stock!.available} units lasts about ${f.daysOfCover} days, and a reorder placed today takes ${f.planning.leadTimeDays} days to arrive.`,
        suggestedAction: `${orderAction(item, 'today')} Stock runs out ${f.stockOutDate ? `on ${f.stockOutDate}` : `in about ${f.daysOfCover} days`}, ${daysOutOfStock(f, 0)} days before an order placed today could arrive (${f.planning.leadTimeDays}-day lead time). Confirm the real arrival date with your supplier.`,
        decision: restockDecision(item, 0, 'ordered today'),
        impactScore: clamp01(0.5 + Math.min(0.4, item.unitsLast28 / 200)),
        confidenceScore: CONFIDENCE_SCORE[confidence],
        urgencyScore: urgent ? 0.95 : 0.8,
        evidenceQuality: confidence,
        limitations: [...limitationsFor(f), ...alreadyOrdered(f), ...seasonAhead(f, seasons, today)],
        evidence: { source: 'INVENTORY_FORECAST', ...variantEvidence(item), inventoryInterpretation: 'CURRENT_PACE_NOT_PREDICTION' },
      });
    } else {
      const soon = risk === 'REORDER_SOON';
      const orderBy = f.reorderDate !== null && f.reorderDate > today ? `by ${f.reorderDate}` : 'today';
      drafts.push({
        ...base,
        ruleId: 'inventory_reorder_now',
        category: 'INVENTORY_RISK',
        severity: confidence === 'HIGH' && !soon ? 'HIGH' : 'MEDIUM',
        entityType: 'VARIANT',
        entityId: item.variantId,
        externalEntityId: null,
        entityName: name(item),
        title: soon ? 'Order in the next few days' : 'Time to reorder',
        summary: soon
          ? `The stock lasts about ${f.daysOfCover} days and a new order takes ${f.planning.leadTimeDays} days to arrive, so with your ${f.planning.safetyBufferDays}-day safety buffer the order has to be placed ${orderBy}.`
          : `${orderedBeyondIncoming(f) > 0 ? `Available stock plus the ${unitsText(orderedBeyondIncoming(f))} on purchases marked as ordered` : 'Available plus incoming stock'} (${f.stock!.position} units) is at or below the reorder point of ${f.reorderPoint} units, which covers the ${f.planning.leadTimeDays}-day lead time and the ${f.planning.safetyBufferDays}-day safety buffer at the current pace.`,
        suggestedAction: `${orderAction(item, orderBy)} The number covers the ${f.planning.leadTimeDays}-day lead time, the ${f.planning.safetyBufferDays}-day safety buffer and ${DEFAULT_COVER_DAYS} days after that at ${round(f.unitsPerDay!)} units a day, less what you have and what is coming.`,
        decision: restockDecision(item, f.planning.safetyBufferDays, `ordered ${f.planning.safetyBufferDays} days from now, using up the safety buffer`),
        impactScore: clamp01(0.35 + Math.min(0.4, item.unitsLast28 / 200)),
        confidenceScore: CONFIDENCE_SCORE[confidence],
        urgencyScore: soon ? 0.5 : 0.65,
        evidenceQuality: confidence,
        limitations: [...limitationsFor(f), ...seasonAhead(f, seasons, today)],
        evidence: { source: 'INVENTORY_FORECAST', ...variantEvidence(item), inventoryInterpretation: 'CURRENT_PACE_NOT_PREDICTION' },
      });
    }
  }

  // Already empty: the order is late, so what it costs is every day until the stock is back.
  for (const item of input.forecasts) {
    // A draft or archived product that ran out was taken off sale on purpose.
    if (!isSoldOut(item) || (item.product.status ?? 'ACTIVE') !== 'ACTIVE') continue;
    const f = item.forecast;
    const confidence = f.confidence!.level;
    const pace = round(f.unitsPerDay!);
    const lead = f.planning.leadTimeDays;
    const coming = Math.max(f.stock!.incoming, f.onOrder?.ordered ?? 0);
    const enoughComing = unitsToOrder(f) === 0 && coming > 0;
    const decision = restockDecision(item, 0, 'ordered today');
    if (item.sellsWithoutStock) decision.moneyAtStake = unknownMoney('Customers can still order it with no stock left, so the sales are late and not lost.');
    else if (enoughComing) decision.moneyAtStake = unknownMoney('The stock that is coming is enough, but its arrival day is not known, so the days without stock cannot be counted.');
    decision.because![0]!.summary = `No units are left and it sold ${pace} a day; a reorder takes ${lead} days to arrive.`;
    drafts.push({
      ...base,
      ruleId: 'inventory_sold_out',
      category: 'INVENTORY_RISK',
      severity: 'CRITICAL',
      entityType: 'VARIANT',
      entityId: item.variantId,
      externalEntityId: null,
      entityName: name(item),
      title: item.sellsWithoutStock ? 'Customers are ordering a product you have none of' : 'A product that was selling is sold out',
      summary: item.sellsWithoutStock
        ? `${name(item)} has no stock left and Shopify still takes orders for it. It sells ${pace} units a day.`
        : `${name(item)} sold ${pace} units a day while it was in stock, and there are none left to sell.`,
      suggestedAction: `${orderAction(item, 'today')}${enoughComing ? '' : ` An order placed today arrives in about ${lead} days.`} ${item.sellsWithoutStock ? 'Until then, tell customers on the product page when it will ship.' : 'Ask for part of it sooner if your supplier can.'}`,
      decision,
      impactScore: clamp01(0.6 + Math.min(0.4, item.unitsLast28 / 200)),
      confidenceScore: CONFIDENCE_SCORE[confidence],
      urgencyScore: 1,
      evidenceQuality: confidence,
      limitations: [...limitationsFor(f), ...alreadyOrdered(f), ...seasonAhead(f, seasons, today)],
      evidence: { source: 'INVENTORY_FORECAST', ...variantEvidence(item), inventoryInterpretation: 'CURRENT_PACE_NOT_PREDICTION' },
    });
  }

  // 3. Paid spend on a product whose stock is about to run out. Mapped spend must be known, positive and confidently mapped.
  const byProduct = new Map<string, ForecastFact[]>();
  for (const item of input.forecasts) byProduct.set(item.product.id, [...(byProduct.get(item.product.id) ?? []), item]);
  for (const spend of input.spend) {
    if (spend.spend === null || spend.spend <= 0 || spend.exactMappedAdCount < 1) continue;
    if (!spend.merchantConfirmed && spend.mappingConfidence < MIN_MAPPING_CONFIDENCE) continue;
    const variants = byProduct.get(spend.productId) ?? [];
    const totalUnits = variants.reduce((sum, v) => sum + v.unitsLast28, 0);
    if (totalUnits < MIN_UNITS_SOLD) continue;
    // A variant that Shopify still sells with no stock left can be bought, so an ad for it is not wasted.
    const gone = variants.filter((v) => isSoldOut(v) && !v.sellsWithoutStock);
    const risky = [...gone, ...variants.filter((v) => atRisk(v) !== null)];
    // Every variant that carried the sales is empty: the ads lead to nothing.
    const allGone = risky.length > 0 && risky.length === gone.length;
    const riskyUnits = risky.reduce((sum, v) => sum + v.unitsLast28, 0);
    if (risky.length === 0 || riskyUnits / totalUnits < MIN_AT_RISK_UNIT_SHARE) continue;
    const critical = gone.length > 0 || risky.some((v) => atRisk(v) === 'STOCKOUT_BEFORE_RESTOCK');
    const soonest = risky.reduce((best, v) => ((v.forecast.daysOfCover ?? Infinity) < (best.forecast.daysOfCover ?? Infinity) ? v : best));
    const confidence = risky.every((v) => v.forecast.confidence!.level === 'HIGH') && spend.mappingConfidence >= 0.85 ? 'HIGH' : 'MEDIUM';
    const limitations: RecommendationLimitation[] = [...limitationsFor(soonest.forecast)];
    if (!spend.merchantConfirmed) limitations.push({ code: 'AD_MAPPING_NOT_CONFIRMED', message: 'The ads were matched to this product automatically. Confirm the mapping to be sure the spend is for it.' });
    drafts.push({
      ...base,
      ruleId: 'inventory_ads_on_low_stock',
      category: 'INVENTORY_SPEND_CONFLICT',
      severity: critical ? 'CRITICAL' : 'HIGH',
      entityType: 'PRODUCT',
      entityId: spend.productId,
      externalEntityId: null,
      entityName: soonest.product.title,
      title: allGone ? 'Ads are sending traffic to a product that is sold out' : 'Ads are sending traffic to a product that is about to run out',
      summary: allGone
        ? `${soonest.product.title} is sold out${gone.length < variants.length ? ` in ${gone.length} of its ${variants.length} variants, which made ${Math.round((riskyUnits / totalUnits) * 100)}% of its recent sales` : ''}, while ads mapped to it spent ${round(spend.spend)} ${spend.currency} in the last ${spend.windowDays} days.`
        : `${risky.length} of this product's variants (${Math.round((riskyUnits / totalUnits) * 100)}% of its recent units) ${risky.length === 1 ? 'is' : 'are'} at or below the reorder point${critical ? ' and will run out before a reorder could arrive' : ''}, while ads mapped to it spent ${round(spend.spend)} ${spend.currency} in the last ${spend.windowDays} days.`,
      suggestedAction: allGone
        ? `Pause the ads for ${soonest.product.title} until its stock arrives, or point them at a product you have.`
        : `Do not raise spend on ads for ${soonest.product.title}. ${risky.length} of its variants ${risky.length === 1 ? 'runs' : 'run'} out${soonest.forecast.daysOfCover !== null ? ` in about ${Math.max(1, Math.round(soonest.forecast.daysOfCover))} days` : ''}, and ads mapped to it spent ${round(spend.spend)} ${spend.currency} in the last ${spend.windowDays} days. Order stock today, or cut that spend until the order arrives.`,
      decision: adsOnLowStockDecision(soonest, spend, risky.length, critical),
      impactScore: clamp01(0.55 + Math.min(0.3, riskyUnits / 300)),
      confidenceScore: confidence === 'HIGH' ? 0.9 : 0.75,
      urgencyScore: critical ? 0.95 : 0.8,
      evidenceQuality: confidence,
      attributionPrecision: 'EXACT_PRODUCT',
      limitations,
      evidence: {
        source: 'INVENTORY_FORECAST_PLUS_MAPPED_ADS',
        currency: spend.currency,
        mappedSpend: round(spend.spend),
        spendWindowDays: spend.windowDays,
        mappingConfidence: round(spend.mappingConfidence),
        mappedAdCount: spend.exactMappedAdCount,
        variantsAtRisk: risky.length,
        riskUnitShare: round(riskyUnits / totalUnits),
        ...variantEvidence(soonest),
        inventoryInterpretation: 'CURRENT_PACE_NOT_PREDICTION',
      },
    });
  }

  // 4. A large share of the stock's value is slow-moving, with enough of it costed to trust the value.
  const slow = input.slowMoving;
  if (slow && slow.totalValue.state !== 'UNKNOWN' && slow.unitCoverage !== null && slow.unitCoverage >= MIN_COST_COVERAGE && slow.slow.shareOfValue !== null && slow.slow.shareOfValue >= MIN_SLOW_VALUE_SHARE && slow.slow.variants >= MIN_SLOW_VARIANTS && slow.slow.value > 0) {
    const partial = slow.totalValue.state === 'PARTIAL';
    const share = slow.slow.shareOfValue;
    drafts.push({
      ...base,
      observationStart: day(slow.asOf),
      observationEnd: day(slow.asOf, true),
      ruleId: 'inventory_slow_moving_value',
      category: 'INVENTORY_RISK',
      severity: share >= 0.5 ? 'HIGH' : 'MEDIUM',
      entityType: 'STORE',
      entityId: null,
      externalEntityId: null,
      title: 'A large share of your stock value is slow-moving',
      summary: `${Math.round(share * 100)}% of the stock value (${round(slow.slow.value)} ${slow.currency}, ${slow.slow.units} units over ${slow.slow.variants} variants) has more than ${slow.slowMovingDays} days of cover or no sales in 28 days.`,
      suggestedAction: `Stop reordering ${slow.topProducts.slice(0, 3).map((p) => p.title).join(', ') || 'the slow-moving products'} and run a promotion or bundle on them to free up ${round(slow.slow.value)} ${slow.currency} tied up in slow stock (${Math.round(share * 100)}% of your stock value). Skip this if the stock is seasonal.`,
      decision: slowMovingDecision(slow, share),
      impactScore: clamp01(0.3 + share * 0.5),
      confidenceScore: partial ? 0.7 : 0.85,
      urgencyScore: 0.35,
      evidenceQuality: partial ? 'MEDIUM' : 'HIGH',
      attributionPrecision: 'STORE',
      limitations: partial ? [{ code: 'COST_COVERAGE_PARTIAL', message: `Only ${Math.round(slow.unitCoverage * 100)}% of units have a known cost, so the value is the known part.` }] : [],
      evidence: {
        source: 'INVENTORY_VALUATION',
        currency: slow.currency,
        slowMovingValue: round(slow.slow.value),
        slowMovingShareOfValue: round(share),
        slowMovingUnits: slow.slow.units,
        slowMovingVariants: slow.slow.variants,
        slowMovingDays: slow.slowMovingDays,
        stockValue: slow.totalValue.amount,
        costCoverage: round(slow.unitCoverage),
        topProducts: slow.topProducts.slice(0, 5).map((p) => p.title).join(', ').slice(0, 110),
        inventoryInterpretation: 'SLOW_MEANS_LONG_COVER_NOT_UNSELLABLE',
      },
    });
  }

  return drafts;
}
