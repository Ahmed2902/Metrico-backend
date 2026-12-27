import { logger } from '../../lib/logger.js';
import { forecastService, type ForecastService } from './forecast.service.js';
import type { ForecastFact } from './inventory-findings.js';
import { InventoryMarginRepository, UNIT_MARGIN_DAYS } from './inventory-margin.repository.js';
import { productStocks, type ProductStock } from './product-stock.js';
import { valuationService, type ValuationService } from './valuation.service.js';

/** Stock held in a product that is slow-moving: the cost tied up, the cash an overstock push would free. */
export interface SlowStock {
  productId: string;
  title: string;
  value: number;
  units: number;
  currency: string;
  /** The share of the store's units that were costed, so a value built on a thin cost list is not taken at face value. */
  costCoverage: number | null;
}

export interface ProductStockRead {
  currency: string;
  /** Days of cover above which stock counts as slow-moving, for wording. */
  slowMovingDays: number;
  /** Every product with a variant in the forecast, by product id. */
  products: Map<string, ProductStock>;
  /** The products holding the most slow-moving stock value, biggest first. */
  slow: SlowStock[];
}

interface Deps {
  forecast?: Pick<ForecastService, 'compute'>;
  valuation?: Pick<ValuationService, 'read'>;
  margins?: Pick<InventoryMarginRepository, 'unitContribution'>;
}

/** Stock per product for the stock × ads rules: the same forecast, valuation and unit margin the Inventory findings read (AHM-258). */
export class ProductStockService {
  private readonly forecast: Pick<ForecastService, 'compute'>;
  private readonly valuation: Pick<ValuationService, 'read'>;
  private readonly margins: Pick<InventoryMarginRepository, 'unitContribution'>;

  constructor(deps: Deps = {}) {
    this.forecast = deps.forecast ?? forecastService;
    this.valuation = deps.valuation ?? valuationService;
    this.margins = deps.margins ?? new InventoryMarginRepository();
  }

  async read(storeId: string, now: Date): Promise<ProductStockRead> {
    const computed = await this.forecast.compute(storeId, { includeNoDemand: true });
    const valued = await this.valuation.read(storeId, { groupBy: 'product', onlySlowMoving: 'true', sort: 'value_desc', limit: 100 });
    const currency = valued.asOf.currency;
    const unitMargins = new Map(
      (
        await this.margins.unitContribution(storeId, currency, new Date(now.getTime() - UNIT_MARGIN_DAYS * 86_400_000), now).catch((err: unknown) => {
          logger.warn({ err, storeId }, 'Product stock: unit margins not read; margins stay Unknown');
          return [];
        })
      ).map((m) => [m.variantId, m.amount]),
    );
    const facts: ForecastFact[] = computed.items.map((i) => ({
      variantId: i.variantId,
      product: { id: i.product.id, title: i.product.title },
      variant: { displayName: i.variant.displayName, title: i.variant.title },
      unitsLast28: i.unitsLast28,
      forecast: i.forecast,
      sellsWithoutStock: i.variant.sellsWithoutStock,
      unitContribution: unitMargins.has(i.variantId) ? { amount: unitMargins.get(i.variantId)!, currency } : null,
    }));
    const slow = (valued.items as Array<{ productId?: string; title?: string; slowMoving?: { value?: number; units?: number }; coverage?: { unitCoverage?: number | null } }>)
      .flatMap((p): SlowStock[] => (p.productId && p.title && (p.slowMoving?.value ?? 0) > 0 ? [{ productId: p.productId, title: p.title, value: p.slowMoving!.value!, units: p.slowMoving!.units ?? 0, currency, costCoverage: p.coverage?.unitCoverage ?? null }] : []))
      .sort((a, b) => b.value - a.value);
    return { currency, slowMovingDays: valued.slowMovingDays, products: productStocks(facts, currency), slow };
  }
}

export const productStockService = new ProductStockService();
