import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { brainService } from '../business-knowledge/index.js';
import {
  VELOCITY_WINDOWS,
  dayStockStatuses,
  seasonalContext,
  velocityFor,
  windowDates,
  windowDemand,
  type DayDemand,
  type SeasonalEntry,
} from './demand.model.js';
import { INVENTORY_CONTRACT_VERSION, aggregateVariantStock, dailyStockSeries, resolveLocationRules } from './inventory.model.js';
import { InventoryRepository } from './inventory.repository.js';

export const demandListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().max(150).optional(),
  sort: z.enum(['units28_desc', 'units90_desc', 'title']).default('units28_desc'),
  includeNoDemand: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
});
export type DemandListQuery = z.input<typeof demandListQuerySchema>;

const LOOKAHEAD_DAYS = 60;
export const DEMAND_NOTES = [
  'Demand is units ordered, counted when the order was placed. Cancelled and test orders are left out. Refunded and refused units are shown next to it and are not subtracted.',
  'Velocity is units per day over the days the variant could be bought: days it was out of stock are left out so a stock-out does not look like low demand. Windows end yesterday (the last complete store-local day).',
  'Seasonality is context from the merchant’s own calendar in the Business Brain. Metrico does not apply an automatic seasonal model.',
] as const;

export type DemandFactsQuery = { page: number; limit: number; search?: string | undefined; sort: 'units28_desc' | 'units90_desc' | 'title'; includeNoDemand: boolean };
type Repository = Pick<InventoryRepository, 'storeSettings' | 'locations' | 'levels' | 'demandPage' | 'dailyDemand' | 'snapshotsBulk' | 'courierConnected'>;

export async function brainSeasonality(storeId: string): Promise<SeasonalEntry[]> {
  const brain = await brainService.read(storeId);
  const value = brain.sections.SEASONALITY?.value as { items?: SeasonalEntry[] } | undefined;
  return value?.items ?? [];
}

export class DemandService {
  constructor(
    private readonly repository: Repository = new InventoryRepository(),
    private readonly seasonality: (storeId: string) => Promise<SeasonalEntry[]> = brainSeasonality,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async context(storeId: string) {
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    const to = addDateDays(today, -1);
    const dates90 = windowDates(to, 90, addDateDays);
    const window = dateWindow(dates90[0]!, to, store.ianaTimezone);
    const dates28 = dates90.slice(-28);
    return { store, today, to, dates90, dates28, window, from28: dateWindow(dates28[0]!, to, store.ianaTimezone).instantFrom };
  }

  /** Demand and velocity for the variants customers ordered most, with each variant's stock and a stock-out aware rate. */
  async list(storeId: string, rawQuery: DemandListQuery) {
    const query = demandListQuerySchema.parse(rawQuery);
    return this.build(storeId, query, undefined);
  }

  async detail(storeId: string, variantId: string) {
    const res = await this.build(storeId, { page: 1, limit: 1, sort: 'units28_desc', includeNoDemand: true }, variantId);
    const item = res.items[0];
    if (!item) throw new AppError('Demand for this variant was not found', 404, 'INVENTORY_VARIANT_NOT_FOUND');
    return { ...res, items: undefined, item };
  }

  /**
   * Everything known about the variants of one page: orders by day, stock status by day and current stock. The demand
   * reads and the forecast (AHM-199) both start here, so they agree on every number.
   */
  async facts(storeId: string, query: DemandFactsQuery, variantId?: string) {
    const c = await this.context(storeId);
    const tz = c.store.ianaTimezone;
    const [courierConnected, locations, page] = await Promise.all([
      this.repository.courierConnected(storeId),
      this.repository.locations(storeId),
      this.repository.demandPage({ storeId, timezone: tz, from28: c.from28, from90: c.window.instantFrom, to: c.window.instantTo, search: query.search, sort: query.sort, includeNoDemand: query.includeNoDemand, page: query.page, limit: query.limit, variantId }),
    ]);
    const rules = resolveLocationRules(locations);
    const itemIds = page.items.map((i) => i.inventoryItemId).filter((id): id is string => id !== null);
    const [levels, snapshots, daily, entries] = await Promise.all([
      this.repository.levels(itemIds),
      this.repository.snapshotsBulk(itemIds, c.window.instantFrom, c.window.instantTo),
      this.repository.dailyDemand({ storeId, timezone: tz, variantIds: page.items.map((i) => i.variantId), from: c.window.instantFrom, to: c.window.instantTo }),
      this.seasonality(storeId),
    ]);
    const demandByVariant = new Map<string, Map<string, DayDemand>>();
    for (const r of daily) {
      const byDate = demandByVariant.get(r.variantId) ?? new Map<string, DayDemand>();
      byDate.set(r.date, { date: r.date, units: r.units, refundedUnits: r.refundedUnits, refusedUnits: courierConnected ? r.refusedUnits : null });
      demandByVariant.set(r.variantId, byDate);
    }
    const dayEnds = c.dates90.map((d) => dateWindow(d, d, tz).instantTo);
    const rows = page.items.map((row) => {
      const tracked = row.tracked === true;
      const byDate = demandByVariant.get(row.variantId) ?? new Map<string, DayDemand>();
      const series = tracked && row.inventoryItemId ? dailyStockSeries({ dates: c.dates90, dayEnds, snapshots: snapshots.get(row.inventoryItemId) ?? [], rules }) : c.dates90.map((date) => ({ date, onHand: null, available: null, committed: null, incoming: null, locationsObserved: 0 }));
      const statuses = dayStockStatuses(tracked, series);
      const stock = aggregateVariantStock({ tracked, levels: row.inventoryItemId ? (levels.get(row.inventoryItemId) ?? []) : [], rules });
      return { row, tracked, byDate, series, statuses, stock };
    });
    return { context: c, courierConnected, entries, rows, total: page.total };
  }

  private async build(storeId: string, query: DemandFactsQuery, variantId: string | undefined) {
    const { context: c, courierConnected, entries, rows, total } = await this.facts(storeId, query, variantId);
    const items = rows.map(({ row, tracked, byDate, series, statuses, stock }) => {
      const windows = Object.fromEntries(VELOCITY_WINDOWS.map((w) => [String(w), windowDemand(c.dates90.slice(-w), byDate, courierConnected)]));
      const velocity = Object.fromEntries(VELOCITY_WINDOWS.map((w) => [String(w), velocityFor(c.dates90.slice(-w), byDate, statuses)]));
      return {
        variantId: row.variantId,
        product: { id: row.productId, title: row.productTitle, status: row.productStatus, imageUrl: row.productImageUrl ?? null },
        variant: { title: row.variantTitle, displayName: row.displayName, sku: row.sku },
        tracked,
        stock: { state: stock.state, reason: stock.reason, counted: stock.counted, oversold: stock.oversold },
        demand: windows,
        velocity,
        daily: variantId ? c.dates90.map((date) => ({ date, units: byDate.get(date)?.units ?? 0, refundedUnits: byDate.get(date)?.refundedUnits ?? 0, refusedUnits: courierConnected ? (byDate.get(date)?.refusedUnits ?? 0) : null, stock: statuses.get(date) ?? 'UNKNOWN', available: series.find((s) => s.date === date)?.available ?? null })) : undefined,
      };
    });
    return {
      contractVersion: INVENTORY_CONTRACT_VERSION,
      range: { from: c.dates90[0]!, to: c.to, timezone: c.store.ianaTimezone, windows: [...VELOCITY_WINDOWS] },
      courier: courierConnected
        ? { connected: true, mode: 'COURIER_CONNECTED' as const, note: 'Refused units are units on orders whose shipment was returned or failed. They still count as demand.' }
        : { connected: false, mode: 'NO_COURIER' as const, note: 'Connect a courier to see refused units. They are Unknown, not zero.' },
      seasonality: {
        label: 'Your own calendar in the Business Brain (context only)',
        items: seasonalContext(entries, c.dates90[0]!, c.today, LOOKAHEAD_DAYS, addDateDays),
      },
      items,
      pagination: { page: query.page, limit: query.limit, total },
      notes: DEMAND_NOTES,
    };
  }
}

export const demandService = new DemandService();
