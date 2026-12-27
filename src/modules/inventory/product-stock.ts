/**
 * One product's stock as the stock × ads rules need it (AHM-258). Pure: variant forecasts and unit margins go in, a product comes out.
 *
 * It uses the same numbers and the same bars as the inventory findings (a real forecast, enough units sold, a confidence above LOW),
 * so a product here is "at risk" exactly when its variants are on the Inventory screens. A number that cannot be worked out is null
 * with a reason, never 0.
 */
import { unitsToOrder } from './order-advice.js';
import { isEvidenceEnough, isSoldOut, MIN_AT_RISK_UNIT_SHARE, type ForecastFact } from './inventory-findings.js';

export interface ProductStock {
  productId: string;
  title: string;
  /** KNOWN when a trusted forecast stands behind the numbers; UNKNOWN with a reason otherwise. */
  state: 'KNOWN' | 'UNKNOWN';
  reason: string | null;
  unitsLast28: number;
  /** Units a day the product sells at, over the variants that have a trusted forecast. */
  unitsPerDay: number | null;
  available: number | null;
  incoming: number | null;
  /**
   * Days the stock lasts at today's pace. When the variants that carry most of the sales are at risk it is the soonest of those
   * (the product is "about to run out" for the shopper who wants the best seller); otherwise all stock over all sales.
   */
  daysOfCover: number | null;
  /** True when variants holding at least half of the product's recent units are at or below their reorder point or will run out before a reorder could arrive. */
  atRisk: boolean;
  /** True when the product will run out sooner than an order placed today could arrive. */
  stockOutBeforeRestock: boolean;
  /** The stock and pace of the at-risk variants alone (the part an order has to cover). Null when none is at risk. */
  constrained: { variants: number; available: number; incoming: number; unitsPerDay: number; unitsToOrder: number } | null;
  leadTimeDays: number | null;
  safetyBufferDays: number | null;
  /** False when the lead time or safety buffer is only Metrico's starting value. */
  leadTimeConfirmed: boolean;
  /** What one unit leaves after its product cost, weighted by units sold. Null when no variant has a known one. */
  unitContribution: number | null;
  currency: string | null;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW' | null;
}

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

/** Sold out counts as known stock (none) with the pace it sold at. One that Shopify still sells without stock does not run out for the shopper. */
const trustedVariant = (item: ForecastFact) => isEvidenceEnough(item) || (isSoldOut(item) && !item.sellsWithoutStock);

function atRiskVariant(item: ForecastFact): boolean {
  return trustedVariant(item) && (item.forecast.stockOutBeforeRestock === true || item.forecast.status === 'REORDER_NOW');
}

export function unknownProductStock(productId: string, title: string, reason: string, unitsLast28 = 0, margin: { unitContribution: number; currency: string | null } | null = null): ProductStock {
  return {
    productId, title, state: 'UNKNOWN', reason, unitsLast28, unitsPerDay: null, available: null, incoming: null, daysOfCover: null, atRisk: false, stockOutBeforeRestock: false,
    constrained: null, leadTimeDays: null, safetyBufferDays: null, leadTimeConfirmed: false, unitContribution: margin?.unitContribution ?? null, currency: margin?.currency ?? null, confidence: null,
  };
}

/** What one unit leaves after its product cost, weighted by units sold (or evenly when none sold lately). Null when no variant has a known positive one. */
function productMargin(variants: readonly ForecastFact[]): number | null {
  const withMargin = variants.filter((v) => v.unitContribution && v.unitContribution.amount > 0);
  if (withMargin.length === 0) return null;
  const weight = (v: ForecastFact) => Math.max(v.unitsLast28, 0);
  const total = withMargin.reduce((sum, v) => sum + weight(v), 0);
  if (total === 0) return round(withMargin.reduce((sum, v) => sum + v.unitContribution!.amount, 0) / withMargin.length);
  return round(withMargin.reduce((sum, v) => sum + v.unitContribution!.amount * weight(v), 0) / total);
}

/** Groups variant forecasts into products. A product with no trusted forecast is UNKNOWN with the reason, not left out. */
export function productStocks(items: readonly ForecastFact[], currency: string | null): Map<string, ProductStock> {
  const byProduct = new Map<string, ForecastFact[]>();
  for (const item of items) byProduct.set(item.product.id, [...(byProduct.get(item.product.id) ?? []), item]);
  const out = new Map<string, ProductStock>();
  for (const [productId, variants] of byProduct) {
    const title = variants[0]!.product.title;
    const unitsLast28 = variants.reduce((sum, v) => sum + v.unitsLast28, 0);
    const trusted = variants.filter(trustedVariant);
    const margin = productMargin(variants);
    if (trusted.length === 0) {
      const sample = variants.find((v) => v.forecast.reason)?.forecast.reason;
      out.set(productId, unknownProductStock(productId, title, sample ?? 'No variant has a trusted forecast yet (it needs tracked stock, 14 days of history and enough sales).', unitsLast28, margin === null ? null : { unitContribution: margin, currency }));
      continue;
    }
    const pace = trusted.reduce((sum, v) => sum + v.forecast.unitsPerDay!, 0);
    const available = trusted.reduce((sum, v) => sum + v.forecast.stock!.available, 0);
    const incoming = trusted.reduce((sum, v) => sum + v.forecast.stock!.incoming, 0);
    const risky = trusted.filter(atRiskVariant);
    const riskyUnits = risky.reduce((sum, v) => sum + v.unitsLast28, 0);
    const trustedUnits = trusted.reduce((sum, v) => sum + v.unitsLast28, 0);
    const atRisk = risky.length > 0 && trustedUnits > 0 && riskyUnits / trustedUnits >= MIN_AT_RISK_UNIT_SHARE;
    const soonest = risky.reduce<ForecastFact | null>((best, v) => (best === null || (v.forecast.daysOfCover ?? Infinity) < (best.forecast.daysOfCover ?? Infinity) ? v : best), null);
    const daysOfCover = atRisk && soonest ? soonest.forecast.daysOfCover : pace > 0 ? round(available / pace, 1) : null;
    const planned = atRisk && soonest ? soonest : trusted[0]!;
    const confirmed = trusted.every((v) => v.forecast.planning.merchantConfirmed);
    const unitContribution = margin;
    const levels = trusted.map((v) => v.forecast.confidence!.level);
    out.set(productId, {
      productId,
      title,
      state: 'KNOWN',
      reason: null,
      unitsLast28,
      unitsPerDay: round(pace),
      available,
      incoming,
      daysOfCover,
      atRisk,
      stockOutBeforeRestock: atRisk && risky.some((v) => v.forecast.stockOutBeforeRestock === true),
      constrained: atRisk
        ? {
            variants: risky.length,
            available: risky.reduce((sum, v) => sum + v.forecast.stock!.available, 0),
            incoming: risky.reduce((sum, v) => sum + v.forecast.stock!.incoming, 0),
            unitsPerDay: round(risky.reduce((sum, v) => sum + v.forecast.unitsPerDay!, 0)),
            unitsToOrder: risky.reduce((sum, v) => sum + unitsToOrder(v.forecast), 0),
          }
        : null,
      leadTimeDays: planned.forecast.planning.leadTimeDays,
      safetyBufferDays: planned.forecast.planning.safetyBufferDays,
      leadTimeConfirmed: confirmed,
      unitContribution,
      currency: unitContribution !== null ? currency : null,
      confidence: levels.includes('MEDIUM') ? 'MEDIUM' : 'HIGH',
    });
  }
  return out;
}
