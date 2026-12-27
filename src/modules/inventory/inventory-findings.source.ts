import { unifiedAdvertisingRangeQuerySchema } from '../advertising/index.js';
import { unifiedProductAdsService, type FindingDraftSource, type UnifiedProductAdsService } from '../intelligence/index.js';
import { logger } from '../../lib/logger.js';
import { brainSeasonality } from './demand.service.js';
import { forecastService, type ForecastService } from './forecast.service.js';
import { inventoryFindingDrafts, isEvidenceEnough, isSoldOut, type ForecastFact, type InventoryFindingInput, type ProductSpend, type SlowMovingFact } from './inventory-findings.js';
import { InventoryMarginRepository, UNIT_MARGIN_DAYS } from './inventory-margin.repository.js';
import { valuationService, type ValuationService } from './valuation.service.js';

/** Days of mapped ad spend that count as "ads are running now". */
export const INVENTORY_SPEND_DAYS = 7;
/** The most at-risk products whose ad spend is read per run (the best sellers first). */
export const INVENTORY_SPEND_PRODUCTS = 20;

interface Deps {
  forecast?: Pick<ForecastService, 'compute' | 'capture'>;
  valuation?: Pick<ValuationService, 'read'>;
  productAds?: Pick<UnifiedProductAdsService, 'detail'>;
  margins?: Pick<InventoryMarginRepository, 'unitContribution'>;
  /** The calendar the merchant keeps in the Business Brain. */
  seasons?: typeof brainSeasonality;
}

type ValuationRead = Awaited<ReturnType<ValuationService['read']>>;
type ProductAdsDetail = Awaited<ReturnType<UnifiedProductAdsService['detail']>>;

/** Reads the valuation's slow-moving section into the facts the finding needs. */
export function slowMovingFact(read: ValuationRead): SlowMovingFact {
  const products = (read.items as Array<{ title?: string; slowMoving?: { value?: number } }>)
    .map((p) => ({ title: p.title ?? '', value: p.slowMoving?.value ?? 0 }))
    .filter((p) => p.title && p.value > 0)
    .sort((a, b) => b.value - a.value);
  return {
    asOf: read.asOf.date,
    currency: read.asOf.currency,
    slowMovingDays: read.slowMovingDays,
    totalValue: read.totals.value,
    unitCoverage: read.totals.coverage.unitCoverage,
    slow: { variants: read.slowMoving.variants, units: read.slowMoving.units, value: read.slowMoving.value, shareOfValue: read.slowMoving.shareOfValue },
    topProducts: products,
  };
}

export function productSpend(detail: ProductAdsDetail, productId: string, currency: string): ProductSpend {
  const d = detail as unknown as { current: { advertising: { spend: number | null } }; mapping: { confidence: number; merchantConfirmed: boolean; exactMappedAdCount: number }; windows?: { days?: number } };
  return { productId, spend: d.current.advertising.spend, currency, mappingConfidence: d.mapping.confidence, merchantConfirmed: d.mapping.merchantConfirmed, exactMappedAdCount: d.mapping.exactMappedAdCount, windowDays: INVENTORY_SPEND_DAYS };
}

/**
 * Raises inventory findings from the same forecast, valuation and product-ads reads the screens use (AHM-201), and stores
 * the day's forecast for the trend (AHM-199) from the same read. A failed read throws, so the last good findings stay in place.
 * Only the products that are at risk have their ad spend read, so a store with no stock risk reads no ad data.
 */
export function createInventoryFindingSource(deps: Deps = {}): FindingDraftSource {
  const forecast = deps.forecast ?? forecastService;
  const valuation = deps.valuation ?? valuationService;
  const productAds = deps.productAds ?? unifiedProductAdsService;
  const seasons = deps.seasons ?? brainSeasonality;
  const margins = deps.margins ?? new InventoryMarginRepository();
  return async (storeId, now) => {
    const computed = await forecast.compute(storeId, { includeNoDemand: false });
    // The trend capture is a side effect: a failure is logged and never fails the findings run.
    await forecast.capture(storeId, computed).catch((err: unknown) => logger.warn({ err, storeId }, 'Inventory forecast capture failed'));
    const c = computed.facts.context;
    const valued = await valuation.read(storeId, { groupBy: 'product', onlySlowMoving: 'true', sort: 'value_desc', limit: 100 });
    // What each unit leaves after its product cost, so a stock-out can be priced. A read failure leaves the amounts Unknown, not the findings out.
    const unitMargins = new Map(
      (await margins.unitContribution(storeId, valued.asOf.currency, new Date(now.getTime() - UNIT_MARGIN_DAYS * 86_400_000), now).catch((err: unknown) => {
        logger.warn({ err, storeId }, 'Inventory findings: unit margins not read; amounts stay Unknown');
        return [];
      })).map((m) => [m.variantId, m.amount]),
    );
    const facts: ForecastFact[] = computed.items.map((i) => ({
      variantId: i.variantId,
      product: { id: i.product.id, title: i.product.title, status: i.product.status },
      variant: { displayName: i.variant.displayName, title: i.variant.title },
      unitsLast28: i.unitsLast28,
      forecast: i.forecast,
      sellsWithoutStock: i.variant.sellsWithoutStock,
      unitContribution: unitMargins.has(i.variantId) ? { amount: unitMargins.get(i.variantId)!, currency: valued.asOf.currency } : null,
    }));

    // Products with a confident stock risk, best sellers first, and the ad spend mapped to each.
    const atRiskProducts = new Map<string, number>();
    for (const f of facts) {
      if (isSoldOut(f) || (isEvidenceEnough(f) && (f.forecast.stockOutBeforeRestock === true || f.forecast.status === 'REORDER_NOW'))) atRiskProducts.set(f.product.id, (atRiskProducts.get(f.product.id) ?? 0) + f.unitsLast28);
    }
    const ranked = [...atRiskProducts.entries()].sort((a, b) => b[1] - a[1]).slice(0, INVENTORY_SPEND_PRODUCTS).map(([id]) => id);
    const query = unifiedAdvertisingRangeQuerySchema.parse({ days: INVENTORY_SPEND_DAYS });
    const spend: ProductSpend[] = [];
    for (const productId of ranked) {
      try {
        spend.push(productSpend(await productAds.detail(storeId, productId, query, now), productId, valued.asOf.currency));
      } catch (err) {
        // A product with no ad data (or one that cannot be read) simply has no ad finding; the stock findings stand.
        logger.debug({ err, storeId, productId }, 'Inventory findings: product ad spend not read');
      }
    }

    const calendar = await seasons(storeId).catch((err: unknown) => {
      logger.warn({ err, storeId }, 'Inventory findings: calendar not read; no season is named');
      return [];
    });
    const input: InventoryFindingInput = { window: { from: c.dates28[0] ?? c.to, to: c.to }, forecasts: facts, spend, slowMoving: slowMovingFact(valued), seasons: calendar };
    return inventoryFindingDrafts(input);
  };
}
export const inventoryFindingSource = createInventoryFindingSource();
