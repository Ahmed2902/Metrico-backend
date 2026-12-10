import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import {
  INVENTORY_CONTRACT_VERSION,
  INVENTORY_NOTES,
  aggregateVariantStock,
  dailyStockSeries,
  resolveLocationRules,
  type LocationRule,
} from './inventory.model.js';
import { InventoryRepository } from './inventory.repository.js';

export const inventoryListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().max(150).optional(),
  state: z.enum(['KNOWN', 'UNTRACKED', 'NO_COUNTED_LOCATION']).optional(),
  sort: z.enum(['title', 'available_asc', 'available_desc', 'onHand_desc']).default('title'),
});
export const inventoryDetailQuerySchema = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });
export const inventoryParamsSchema = z.object({ id: z.string().uuid() });
export const locationSettingSchema = z.object({ countsTowardStock: z.boolean().nullable() }).strict();
export type InventoryListQuery = z.input<typeof inventoryListQuerySchema>;
export type InventoryDetailQuery = z.input<typeof inventoryDetailQuerySchema>;

export class InventoryService {
  constructor(
    private readonly repository: Pick<InventoryRepository, 'storeSettings' | 'locations' | 'setLocationSetting' | 'stateCounts' | 'knownTotals' | 'page' | 'levels' | 'snapshots'> = new InventoryRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async rules(storeId: string) {
    const locations = await this.repository.locations(storeId);
    const rules = resolveLocationRules(locations);
    return { locations, rules, countedIds: rules.filter((r) => r.counts).map((r) => r.locationId) };
  }

  private describeLocations(rules: LocationRule[]) {
    return rules.map((r) => ({ id: r.locationId, name: r.name, counts: r.counts, source: r.source, needsReview: r.needsReview, reason: r.reason }));
  }

  /** Stock per variant over the locations that count, with the per-location breakdown behind each figure. */
  async list(storeId: string, rawQuery: InventoryListQuery) {
    const query = inventoryListQuerySchema.parse(rawQuery);
    const { rules, countedIds } = await this.rules(storeId);
    const [page, counts, totals] = await Promise.all([
      this.repository.page({ storeId, countedIds, search: query.search, state: query.state, sort: query.sort, page: query.page, limit: query.limit }),
      this.repository.stateCounts(storeId, countedIds),
      this.repository.knownTotals(storeId, countedIds),
    ]);
    const levels = await this.repository.levels(page.items.map((i) => i.inventoryItemId));
    const ruleById = new Map(rules.map((r) => [r.locationId, r]));
    return {
      contractVersion: INVENTORY_CONTRACT_VERSION,
      summary: {
        variants: counts.KNOWN + counts.UNTRACKED + counts.NO_COUNTED_LOCATION,
        byState: counts,
        known: { variants: totals.variants, available: totals.available, onHand: totals.onHand, committed: totals.committed, incoming: totals.incoming, oversoldVariants: totals.oversold },
        locationsNeedingReview: rules.filter((r) => r.needsReview).length,
      },
      locations: this.describeLocations(rules),
      items: page.items.map((row) => this.item(row, levels.get(row.inventoryItemId) ?? [], rules, ruleById)),
      pagination: { page: query.page, limit: query.limit, total: page.total },
      notes: INVENTORY_NOTES,
    };
  }

  private item(
    row: Awaited<ReturnType<InventoryRepository['page']>>['items'][number],
    levels: Array<{ locationId: string; locationName: string; available: number; onHand: number; committed: number; incoming: number; updatedAt: Date }>,
    rules: LocationRule[],
    ruleById: Map<string, LocationRule>,
  ) {
    const stock = aggregateVariantStock({ tracked: row.tracked, levels, rules });
    return {
      variantId: row.variantId,
      inventoryItemId: row.inventoryItemId,
      product: { id: row.productId, title: row.productTitle, status: row.productStatus, imageUrl: row.productImageUrl ?? null },
      variant: { title: row.variantTitle, displayName: row.displayName, sku: row.sku },
      tracked: row.tracked,
      stock,
      // Per-location quantities are shown for a tracked variant only. An untracked variant has no count to break down.
      byLocation: row.tracked
        ? levels.map((l) => ({ locationId: l.locationId, name: l.locationName, counted: ruleById.get(l.locationId)?.counts ?? false, onHand: l.onHand, available: l.available, committed: l.committed, incoming: l.incoming }))
        : [],
    };
  }

  /** One variant with its stock at the end of each of the last `days` store-local days. */
  async detail(storeId: string, variantId: string, rawQuery: InventoryDetailQuery) {
    const query = inventoryDetailQuerySchema.parse(rawQuery);
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const { rules, countedIds } = await this.rules(storeId);
    const page = await this.repository.page({ storeId, countedIds, sort: 'title', page: 1, limit: 1, variantId });
    const row = page.items[0];
    if (!row) throw new AppError('Inventory for this variant was not found', 404, 'INVENTORY_VARIANT_NOT_FOUND');
    const levels = await this.repository.levels([row.inventoryItemId]);
    const ruleById = new Map(rules.map((r) => [r.locationId, r]));
    const to = storeDate(this.now(), store.ianaTimezone);
    const from = addDateDays(to, -(query.days - 1));
    const dates: string[] = [];
    for (let d = from; d <= to; d = addDateDays(d, 1)) dates.push(d);
    const window = dateWindow(from, to, store.ianaTimezone);
    const dayEnds = dates.map((d) => dateWindow(d, d, store.ianaTimezone).instantTo);
    const snapshots = row.tracked ? await this.repository.snapshots(row.inventoryItemId, window.instantFrom, window.instantTo) : [];
    return {
      contractVersion: INVENTORY_CONTRACT_VERSION,
      range: { from, to, timezone: store.ianaTimezone, days: dates.length },
      ...this.item(row, levels.get(row.inventoryItemId) ?? [], rules, ruleById),
      history: row.tracked
        ? { state: 'AVAILABLE' as const, note: 'Stock at the end of each store-local day, carried forward from the last observation. A day before the first observation is Unknown.', days: dailyStockSeries({ dates, dayEnds, snapshots, rules }) }
        : { state: 'UNTRACKED' as const, note: 'Shopify does not track inventory for this variant, so there is no history.', days: [] },
      locations: this.describeLocations(rules),
      notes: INVENTORY_NOTES,
    };
  }

  /** The store's locations and whether each counts toward stock, with the reason. */
  async locations(storeId: string) {
    const { rules } = await this.rules(storeId);
    return { contractVersion: INVENTORY_CONTRACT_VERSION, locations: this.describeLocations(rules), notes: INVENTORY_NOTES };
  }

  /** The merchant's choice. `null` goes back to following Shopify. */
  async setLocation(storeId: string, locationId: string, countsTowardStock: boolean | null) {
    const updated = await this.repository.setLocationSetting(storeId, locationId, countsTowardStock);
    if (!updated) throw new AppError('Location not found', 404, 'INVENTORY_LOCATION_NOT_FOUND');
    return this.locations(storeId);
  }
}

export const inventoryService = new InventoryService();
