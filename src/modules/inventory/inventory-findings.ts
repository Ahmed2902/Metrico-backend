/**
 * Inventory findings (AHM-201, 07.6). Pure: forecast, valuation and mapped-spend facts go in, rule drafts come out.
 *
 * Every rule reads the same numbers the Inventory screens show (forecast 07.4, valuation 07.5, planning 07.3), and only
 * fires over enough evidence: a forecast that exists, sales history long enough (the forecast says so itself), enough units
 * sold to trust the pace, and a confidence that is not LOW. A missing number never becomes a guess, and a result with
 * a lead time that is only Metrico's starting value says so instead of sounding sure.
 *
 *   inventory_stockout_before_restock   stock runs out sooner than a reorder placed today could arrive
 *   inventory_reorder_now               position (available plus incoming) is at or below the reorder point
 *   inventory_ads_on_low_stock          mapped ad spend is running on a product whose stock is about to run out
 *   inventory_slow_moving_value         a large share of the stock's value will take a long time to sell
 */
import type { RecommendationDraft, RecommendationLimitation } from '../intelligence/index.js';
import type { Forecast } from './forecast.model.js';

export const INVENTORY_RULE_VERSION = '1';
/** Units sold in the 28-day window before a pace is trusted for a finding. */
export const MIN_UNITS_SOLD = 10;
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
  product: { id: string; title: string };
  variant: { displayName: string | null; title: string | null };
  unitsLast28: number;
  forecast: Forecast;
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

function variantEvidence(item: ForecastFact) {
  const f = item.forecast;
  return {
    stockAvailable: f.stock!.available,
    stockIncoming: f.stock!.incoming,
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
  };
}

/** The variants a rule can stand on, with the reason they are at risk. */
function atRisk(item: ForecastFact): 'STOCKOUT_BEFORE_RESTOCK' | 'REORDER_NOW' | null {
  if (!isEvidenceEnough(item)) return null;
  if (item.forecast.stockOutBeforeRestock === true) return 'STOCKOUT_BEFORE_RESTOCK';
  if (item.forecast.status === 'REORDER_NOW') return 'REORDER_NOW';
  return null;
}

export function inventoryFindingDrafts(input: InventoryFindingInput): RecommendationDraft[] {
  const drafts: RecommendationDraft[] = [];
  const observationStart = day(input.window.from);
  const observationEnd = day(input.window.to, true);
  const base = { ruleVersion: INVENTORY_RULE_VERSION, observationStart, observationEnd, comparisonStart: null, comparisonEnd: null, attributionPrecision: 'SHOPIFY_COMMERCE' as const };

  // 1 and 2. Per variant. A variant that will run out before a reorder could arrive gets that finding only: it already says "reorder now".
  for (const item of input.forecasts) {
    const risk = atRisk(item);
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
        summary: `At ${round(f.unitsPerDay!)} units a day, the ${f.stock!.available} units in stock last about ${f.daysOfCover} days, and a reorder placed today takes ${f.planning.leadTimeDays} days to arrive.`,
        suggestedAction: 'Reorder now and consider protecting what is left (slower paid push, or a waitlist), then confirm the real arrival date with your supplier.',
        impactScore: clamp01(0.5 + Math.min(0.4, item.unitsLast28 / 200)),
        confidenceScore: CONFIDENCE_SCORE[confidence],
        urgencyScore: urgent ? 0.95 : 0.8,
        evidenceQuality: confidence,
        limitations: limitationsFor(f),
        evidence: { source: 'INVENTORY_FORECAST', ...variantEvidence(item), inventoryInterpretation: 'CURRENT_PACE_NOT_PREDICTION' },
      });
    } else {
      drafts.push({
        ...base,
        ruleId: 'inventory_reorder_now',
        category: 'INVENTORY_RISK',
        severity: confidence === 'HIGH' ? 'HIGH' : 'MEDIUM',
        entityType: 'VARIANT',
        entityId: item.variantId,
        externalEntityId: null,
        entityName: name(item),
        title: 'Time to reorder',
        summary: `Available plus incoming stock (${f.stock!.position} units) is at or below the reorder point of ${f.reorderPoint} units, which covers the ${f.planning.leadTimeDays}-day lead time and the ${f.planning.safetyBufferDays}-day safety buffer at the current pace.`,
        suggestedAction: 'Place a reorder with your supplier. The reorder point is your sales pace times lead time plus safety buffer.',
        impactScore: clamp01(0.35 + Math.min(0.4, item.unitsLast28 / 200)),
        confidenceScore: CONFIDENCE_SCORE[confidence],
        urgencyScore: 0.65,
        evidenceQuality: confidence,
        limitations: limitationsFor(f),
        evidence: { source: 'INVENTORY_FORECAST', ...variantEvidence(item), inventoryInterpretation: 'CURRENT_PACE_NOT_PREDICTION' },
      });
    }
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
    const risky = variants.filter((v) => atRisk(v) !== null);
    const riskyUnits = risky.reduce((sum, v) => sum + v.unitsLast28, 0);
    if (risky.length === 0 || riskyUnits / totalUnits < MIN_AT_RISK_UNIT_SHARE) continue;
    const critical = risky.some((v) => atRisk(v) === 'STOCKOUT_BEFORE_RESTOCK');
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
      title: 'Ads are sending traffic to a product that is about to run out',
      summary: `${risky.length} of this product's variants (${Math.round((riskyUnits / totalUnits) * 100)}% of its recent units) are at or below the reorder point${critical ? ' and will run out before a reorder could arrive' : ''}, while ads mapped to it spent ${round(spend.spend)} ${spend.currency} in the last ${spend.windowDays} days.`,
      suggestedAction: 'Protect the stock before scaling this product’s ads: reorder, or slow the spend until stock is confirmed.',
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
      suggestedAction: 'Review the slow-moving products: a promotion or bundle, stop reordering, or confirm the stock is seasonal.',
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
