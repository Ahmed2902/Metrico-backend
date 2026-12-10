import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { costService, type CostService } from '../costs/index.js';
import { forecastService, type ForecastService } from './forecast.service.js';
import { INVENTORY_CONTRACT_VERSION } from './inventory.model.js';
import { InventoryRepository } from './inventory.repository.js';
import { planningService, type PlanningService } from './planning.service.js';
import { addToGroup, emptyGroup, finish, valueVariant, type Group, type VariantFacts, type VariantValuation } from './valuation.model.js';
import { ValuationRepository } from './valuation.repository.js';

/** The most variants one valuation covers (the best sellers first, then the rest). A larger store is told it was cut. */
export const VALUATION_MAX_VARIANTS = 2000;

export const valuationQuerySchema = z.object({
  groupBy: z.enum(['variant', 'product', 'collection']).default('variant'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().max(150).optional(),
  sort: z.enum(['value_desc', 'units_desc', 'title']).default('value_desc'),
  slowMovingDays: z.coerce.number().int().min(1).max(730).optional(),
  onlySlowMoving: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  variantId: z.uuid().optional(),
  /** Only this product's variants in the list (totals stay store-wide). */
  productId: z.uuid().optional(),
});
export type ValuationQuery = z.input<typeof valuationQuerySchema>;

export const VALUATION_NOTES = [
  'Stock value is available units times the unit cost from the cost model: the Metrico override if there is one, else the Shopify cost, plus custom COGS items charged per unit. It is the same cost as profit uses.',
  'A unit whose cost is not known is not valued at 0. The value is the known part, labelled partial, and coverage says what share of units it covers.',
  'Stock that is not tracked, or sits only at locations that do not count, has no count and is not valued. Oversold variants (available below zero) hold no units.',
  'Slow-moving stock has more days of cover than the setting (default 90), or no sales in the last 28 days. Stock without enough sales history is shown separately, not counted as slow-moving.',
  'A product in several collections is counted in each of them, so collection values do not add up to the total.',
] as const;

type ValuedItem = { facts: VariantFacts; valuation: VariantValuation; item: Awaited<ReturnType<ForecastService['compute']>>['items'][number]; collections: Array<{ id: string; title: string }> };

/** Stock value and cost coverage (AHM-200). Stock and days of cover come from the forecast facts, the unit cost from the cost model's resolver. */
export class ValuationService {
  constructor(
    private readonly forecast: Pick<ForecastService, 'compute'> = forecastService,
    private readonly costs: Pick<CostService, 'unitCostsAt'> = costService,
    private readonly planning: Pick<PlanningService, 'slowMovingDays'> = planningService,
    private readonly repository: Pick<ValuationRepository, 'collectionsByProduct'> = new ValuationRepository(),
    private readonly inventory: Pick<InventoryRepository, 'storeSettings'> = new InventoryRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(storeId: string, rawQuery: ValuationQuery) {
    const query = valuationQuerySchema.parse(rawQuery);
    const store = await this.inventory.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const slowDays = query.slowMovingDays ?? (await this.planning.slowMovingDays(storeId));
    const { facts: base, items, truncated } = await this.forecast.compute(storeId, { includeNoDemand: true, limit: VALUATION_MAX_VARIANTS });
    const refs = items.map((i) => ({ variantId: i.variantId, productId: i.product.id }));
    const [costs, collections] = await Promise.all([this.costs.unitCostsAt(storeId, refs, this.now()), this.repository.collectionsByProduct(storeId, [...new Set(refs.map((r) => r.productId))])]);

    const valued: ValuedItem[] = items.map((item) => {
      const facts: VariantFacts = {
        variantId: item.variantId,
        productId: item.product.id,
        stock: item.forecast.stock ? { available: item.forecast.stock.available } : null,
        stockReason: item.forecast.stock ? null : item.forecast.reason,
        cost: costs.get(item.variantId)!,
        daysOfCover: item.forecast.daysOfCover,
        forecastState: item.forecast.state,
      };
      return { facts, valuation: valueVariant(facts, slowDays), item, collections: collections.get(item.product.id) ?? [] };
    });

    const total = emptyGroup();
    for (const v of valued) addToGroup(total, v.facts, v.valuation);
    const totals = finish(total);

    const scoped = query.productId ? valued.filter((v) => v.item.product.id === query.productId) : valued;
    const rows = this.group(scoped, query.groupBy, slowDays);
    const needle = query.search?.toLowerCase();
    const filtered = rows
      .filter((r) => !needle || r.title.toLowerCase().includes(needle) || (r.subtitle ?? '').toLowerCase().includes(needle))
      .filter((r) => !query.variantId || r.id === query.variantId)
      .filter((r) => !query.onlySlowMoving || r.hasSlowMoving);
    const sorted = [...filtered].sort((a, b) => {
      const byTitle = a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
      if (query.sort === 'title') return byTitle;
      if (query.sort === 'units_desc') return b.units - a.units || byTitle;
      // Unknown values sort last, never as 0.
      return (b.valueAmount ?? -1) - (a.valueAmount ?? -1) || byTitle;
    });
    const start = (query.page - 1) * query.limit;
    return {
      contractVersion: INVENTORY_CONTRACT_VERSION,
      asOf: { date: base.context.today, timezone: store.ianaTimezone, currency: store.currencyCode },
      slowMovingDays: slowDays,
      totals: { variants: totals.variants, units: totals.units, value: totals.value, coverage: { unitCoverage: totals.coverage, unitsKnownCost: totals.unitsKnownCost, unitsUnknownCost: totals.unitsUnknownCost, variantsStockUnknown: totals.variantsStockUnknown }, oversoldVariants: totals.oversoldVariants },
      slowMoving: { days: slowDays, ...totals.slowMoving, shareOfValue: totals.value.amount ? Math.round((totals.slowMoving.value / totals.value.amount) * 10_000) / 10_000 : null },
      groupBy: query.groupBy,
      items: sorted.slice(start, start + query.limit).map((r) => r.payload),
      pagination: { page: query.page, limit: query.limit, total: sorted.length },
      ...(truncated ? { truncated: { shown: items.length, total: base.total, hint: `Only ${items.length} variants (best sellers first) are valued.` } } : {}),
      notes: VALUATION_NOTES,
    };
  }

  private group(valued: ValuedItem[], by: 'variant' | 'product' | 'collection', slowDays: number) {
    type Row = { id: string; title: string; subtitle: string | null; units: number; valueAmount: number | null; hasSlowMoving: boolean; payload: Record<string, unknown> };
    if (by === 'variant') {
      return valued.map(({ facts, valuation, item }): Row => ({
        id: item.variantId,
        title: item.product.title,
        subtitle: `${item.variant.displayName ?? item.variant.title} ${item.variant.sku ?? ''}`.trim(),
        units: valuation.units,
        valueAmount: valuation.value.amount,
        hasSlowMoving: valuation.slowMoving === 'SLOW',
        payload: {
          variantId: item.variantId,
          product: item.product,
          variant: item.variant,
          stock: facts.stock ? { state: 'KNOWN', available: facts.stock.available, units: valuation.units, oversold: valuation.oversold } : { state: 'UNKNOWN', available: null, units: null, oversold: false, reason: facts.stockReason },
          unitCost: { state: facts.cost.status, amount: facts.cost.unitCost, baseCost: facts.cost.baseCost, customCost: facts.cost.customCost, customItems: facts.cost.customItems, source: facts.cost.source, currency: facts.cost.currency, reason: facts.cost.reason },
          value: valuation.value,
          cover: { daysOfCover: facts.daysOfCover, unitsPerDay: item.forecast.unitsPerDay, forecastState: facts.forecastState },
          slowMoving: valuation.slowMoving === null ? null : { state: valuation.slowMoving, reason: valuation.slowReason, thresholdDays: slowDays },
        },
      }));
    }
    const groups = new Map<string, { id: string; title: string; status: string | null; group: Group }>();
    for (const v of valued) {
      const keys = by === 'product' ? [{ id: v.item.product.id, title: v.item.product.title, status: v.item.product.status }] : v.collections.map((c) => ({ id: c.id, title: c.title, status: null }));
      for (const k of keys) {
        const g = groups.get(k.id) ?? { id: k.id, title: k.title, status: k.status, group: emptyGroup() };
        addToGroup(g.group, v.facts, v.valuation);
        groups.set(k.id, g);
      }
    }
    return [...groups.values()].map(({ id, title, status, group }): Row => {
      const g = finish(group);
      return {
        id,
        title,
        subtitle: null,
        units: g.units,
        valueAmount: g.value.amount,
        hasSlowMoving: g.slowMoving.variants > 0,
        payload: {
          [by === 'product' ? 'productId' : 'collectionId']: id,
          title,
          ...(status ? { status } : {}),
          variants: g.variants,
          units: g.units,
          value: g.value,
          coverage: { unitCoverage: g.coverage, unitsKnownCost: g.unitsKnownCost, unitsUnknownCost: g.unitsUnknownCost, variantsStockUnknown: g.variantsStockUnknown },
          slowMoving: { days: slowDays, ...g.slowMoving },
        },
      };
    });
  }
}

export const valuationService = new ValuationService();
