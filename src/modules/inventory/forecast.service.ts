import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { addDateDays } from '../../lib/store-dates.js';
import { VELOCITY_WINDOWS, seasonalContext, velocityFor } from './demand.model.js';
import { demandService, type DemandService } from './demand.service.js';
import { FORECAST_WINDOW_DAYS, MIN_HISTORY_DAYS, REORDER_SOON_DAYS, forecastFor, weeklyRates, type Forecast } from './forecast.model.js';
import { ForecastRepository } from './forecast.repository.js';
import { INVENTORY_CONTRACT_VERSION } from './inventory.model.js';
import { planningService, type PlanningService } from './planning.service.js';
import { StockPurchaseRepository } from './purchase.repository.js';

/** The most variants one forecast read or daily capture covers (the best sellers first). A larger store is told it was cut. */
export const FORECAST_MAX_VARIANTS = 1000;
const HISTORY_SHOWN = 90;
const LOOKAHEAD_DAYS = 120;

export const FORECAST_FILTERS = ['ALL', 'REORDER_NOW', 'REORDER_SOON', 'OK', 'OUT_OF_STOCK', 'NOT_ENOUGH_HISTORY', 'NO_DEMAND', 'NO_FORECAST'] as const;
export type ForecastFilter = (typeof FORECAST_FILTERS)[number];

export const forecastListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().max(150).optional(),
  status: z.enum(FORECAST_FILTERS).default('ALL'),
  sort: z.enum(['urgency', 'days_of_cover_asc', 'units28_desc', 'title']).default('urgency'),
  includeNoDemand: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
});
export type ForecastListQuery = z.input<typeof forecastListQuerySchema>;

export const FORECAST_NOTES = [
  'Days of cover is available stock divided by units per day over the last 28 complete days the variant could be bought (days out of stock are left out). The stock-out date is the first day expected with no stock left, at that pace.',
  'The reorder point is units per day times (lead time plus safety buffer). A variant is “reorder now” when available plus incoming units are at or below it, and “reorder soon” when that happens within 7 days.',
  'Incoming units are the ones Shopify reports. Shopify does not say when they arrive, so the stock-out date counts only what is available now.',
  'A forecast needs tracked stock and at least 14 days the variant could be bought. Otherwise it says why it has none. No sales means no stock-out date, not infinite cover.',
  'Confidence comes from how long the history is, how steady weekly sales are, how many units sold and whether stock and lead time are known. It is not a probability.',
] as const;

/** Added only when a variant is on an ordered purchase. */
const PURCHASES_NOTE = 'Units on purchases marked as ordered in Metrico count as already coming. When Shopify also reports incoming units, the larger of the two is used, so one delivery is not counted twice. A planned purchase does not change the status.';

const URGENCY: Record<string, number> = { OUT_OF_STOCK: 0, REORDER_NOW: 1, REORDER_SOON: 2, OK: 3, NOT_ENOUGH_HISTORY: 4, NO_DEMAND: 5, NO_FORECAST: 6 };
/** Lower is more urgent. An out-of-stock variant with demand comes first. */
const rank = (f: Forecast) => (f.state === 'OUT_OF_STOCK' ? (f.unitsPerDay && f.unitsPerDay > 0 ? 0 : 4) : f.status ? URGENCY[f.status]! : URGENCY[f.state]!);
const matches = (f: Forecast, filter: ForecastFilter) => filter === 'ALL' || f.status === filter || f.state === filter;

type Facts = Pick<DemandService, 'facts'>;
type Planning = Pick<PlanningService, 'resolveMany'>;

/** Stock-out and reorder forecast per variant (AHM-199), built on the same facts as demand and velocity (AHM-197) and the lead times of AHM-198. */
export class ForecastService {
  constructor(
    private readonly demand: Facts = demandService,
    private readonly planning: Planning = planningService,
    private readonly repository: Pick<ForecastRepository, 'replaceDay' | 'history' | 'latest'> = new ForecastRepository(),
    private readonly purchases: Pick<StockPurchaseRepository, 'unitsOnOrder'> = new StockPurchaseRepository(),
  ) {}

  /** The forecast of every variant (best sellers first, up to `limit`). Valuation reads the same items, so stock and cover agree. */
  async compute(storeId: string, input: { search?: string | undefined; includeNoDemand: boolean; variantId?: string; limit?: number }) {
    const facts = await this.demand.facts(storeId, { page: 1, limit: input.variantId ? 1 : (input.limit ?? FORECAST_MAX_VARIANTS), search: input.search, sort: 'units28_desc', includeNoDemand: input.includeNoDemand || input.variantId !== undefined }, input.variantId);
    const c = facts.context;
    const [resolved, onOrder] = await Promise.all([
      this.planning.resolveMany(storeId, facts.rows.map((r) => ({ variantId: r.row.variantId, productId: r.row.productId }))),
      this.purchases.unitsOnOrder(storeId, facts.rows.map((r) => r.row.variantId)),
    ]);
    const items = facts.rows.map(({ row, tracked, byDate, statuses, stock }) => {
      const plan = resolved.get(row.variantId)!;
      const forecast = forecastFor({
        today: c.today,
        tracked,
        stock,
        velocity: velocityFor(c.dates28, byDate, statuses),
        weeklyRates: weeklyRates(c.dates28, byDate, statuses),
        planning: { leadTimeDays: plan.leadTimeDays.value, safetyBufferDays: plan.safetyBufferDays.value, merchantConfirmed: plan.leadTimeDays.merchantConfirmed && plan.safetyBufferDays.merchantConfirmed },
        onOrder: onOrder.get(row.variantId),
        addDays: addDateDays,
      });
      return {
        variantId: row.variantId,
        product: { id: row.productId, title: row.productTitle, status: row.productStatus, imageUrl: row.productImageUrl ?? null },
        variant: { title: row.variantTitle, displayName: row.displayName, sku: row.sku, sellsWithoutStock: row.inventoryPolicy === 'CONTINUE' },
        supplier: plan.supplierName.value,
        planningSources: { leadTimeDays: plan.leadTimeDays.source, safetyBufferDays: plan.safetyBufferDays.source, supplierName: plan.supplierName.source },
        unitsLast28: row.units28,
        forecast,
      };
    });
    return { facts, items, truncated: facts.total > facts.rows.length };
  }

  private envelope(c: Awaited<ReturnType<ForecastService['compute']>>['facts'], items: Array<{ forecast: Forecast }>) {
    const ctx = c.context;
    return {
      contractVersion: INVENTORY_CONTRACT_VERSION,
      asOf: { date: ctx.today, timezone: ctx.store.ianaTimezone, demandWindow: { from: ctx.dates28[0]!, to: ctx.to, days: FORECAST_WINDOW_DAYS } },
      thresholds: { minHistoryDays: MIN_HISTORY_DAYS, reorderSoonDays: REORDER_SOON_DAYS, velocityWindows: [...VELOCITY_WINDOWS] },
      seasonality: { label: 'Your own calendar in the Business Brain (context only)', items: seasonalContext(c.entries, ctx.dates28[0]!, ctx.today, LOOKAHEAD_DAYS, addDateDays) },
      notes: items.some((i) => (i.forecast.onOrder?.ordered ?? 0) > 0) ? [...FORECAST_NOTES, PURCHASES_NOTE] : FORECAST_NOTES,
    };
  }

  async list(storeId: string, rawQuery: ForecastListQuery) {
    const query = forecastListQuerySchema.parse(rawQuery);
    const { facts, items, truncated } = await this.compute(storeId, { search: query.search, includeNoDemand: query.includeNoDemand });
    const byState: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    for (const i of items) {
      byState[i.forecast.state] = (byState[i.forecast.state] ?? 0) + 1;
      if (i.forecast.status) byStatus[i.forecast.status] = (byStatus[i.forecast.status] ?? 0) + 1;
    }
    const filtered = items.filter((i) => matches(i.forecast, query.status));
    const cover = (i: (typeof items)[number]) => i.forecast.daysOfCover ?? Number.POSITIVE_INFINITY;
    const sorted = [...filtered].sort((a, b) => {
      const byTitle = a.product.title.localeCompare(b.product.title) || a.variantId.localeCompare(b.variantId);
      if (query.sort === 'title') return byTitle;
      if (query.sort === 'units28_desc') return b.unitsLast28 - a.unitsLast28 || byTitle;
      if (query.sort === 'days_of_cover_asc') return cover(a) - cover(b) || byTitle;
      return rank(a.forecast) - rank(b.forecast) || cover(a) - cover(b) || b.unitsLast28 - a.unitsLast28 || byTitle;
    });
    const start = (query.page - 1) * query.limit;
    return {
      ...this.envelope(facts, items),
      counts: { total: items.length, byState, byStatus },
      items: sorted.slice(start, start + query.limit),
      pagination: { page: query.page, limit: query.limit, total: sorted.length },
      ...(truncated ? { truncated: { shown: items.length, total: facts.total, hint: `Only the ${items.length} best-selling variants are forecast.` } } : {}),
      stored: await this.repository.latest(storeId),
    };
  }

  /** One variant: today's forecast and its stored daily trend (newest first). */
  async detail(storeId: string, variantId: string) {
    const { facts, items } = await this.compute(storeId, { includeNoDemand: true, variantId });
    const item = items[0];
    if (!item) throw new AppError('This variant was not found', 404, 'INVENTORY_VARIANT_NOT_FOUND');
    const history = await this.repository.history(storeId, variantId, HISTORY_SHOWN);
    return { ...this.envelope(facts, items), item, history: { note: 'Stored once a day with the daily findings run, newest first. A day without a row was not captured.', days: history } };
  }

  /** Stores today's forecast for the store (best sellers first), replacing an earlier capture of the same day. Called by the daily findings run. */
  async capture(storeId: string, computed?: Pick<Awaited<ReturnType<ForecastService['compute']>>, 'facts' | 'items'>) {
    const { facts, items } = computed ?? (await this.compute(storeId, { includeNoDemand: false }));
    const stored = await this.repository.replaceDay(storeId, facts.context.today, items.map((i) => ({ variantId: i.variantId, forecast: i.forecast })), addDateDays);
    return { date: facts.context.today, stored };
  }
}

export const forecastService = new ForecastService();
