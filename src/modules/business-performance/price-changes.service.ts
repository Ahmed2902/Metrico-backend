import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { logger } from '../../lib/logger.js';
import { addDateDays, dateWindow, startOfStoreDate, storeDate } from '../../lib/store-dates.js';
import { unifiedAdvertisingScopeService, type UnifiedAdvertisingScopeService } from '../advertising/index.js';
import { UnifiedProductAdsRepository } from '../intelligence/index.js';
import { InventoryRepository, dailyStockSeries, dayStockStatuses, resolveLocationRules, windowDates } from '../inventory/index.js';
import {
  PRICE_CHANGE_CONFIG,
  daysBetween,
  detectOrderPriceChanges,
  evaluatePriceChange,
  newestFirst,
  priceChangeWindow,
  withoutRecorded,
  type PriceChange,
  type PriceChangeWindow,
  type VariantDay,
} from './price-changes.js';
import { ORDER_PRICE_VARIANT_LIMIT, PriceChangesRepository } from './price-changes.repository.js';

export const priceChangesQuerySchema = z.object({
  days: z.coerce.number().int().min(7).max(365).default(90),
  productId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type PriceChangesQuery = z.infer<typeof priceChangesQuerySchema>;

/** Changes evaluated together. It bounds every read below to this many variants and products. */
const EVALUATE_BATCH = 100;

type InventoryReads = Pick<InventoryRepository, 'storeSettings' | 'locations' | 'dailyDemand' | 'snapshotsBulk' | 'courierConnected'>;
type PriceReads = Pick<PriceChangesRepository, 'recordingSince' | 'firstOrderAt' | 'recordedPage' | 'recordedForProducts' | 'orderPrices' | 'variants' | 'variantDays' | 'dailyUnits'>;

interface Context {
  storeId: string;
  currency: string;
  timezone: string;
  today: string;
  from: string;
  recordingSince: Date | null;
}

/** Units without economics for the day (an order that arrived between the two reads): still being prepared, never zero profit. */
const NOT_READY = { netRevenue: null, profit: null, pendingLines: 1, revenueUnknownLines: 0, costUnknownLines: 0, listTotal: null, discountTotal: null };

/**
 * What sales and profit did before and after each price change. Reads only: it never rebuilds line economics or calls a
 * provider, so an order whose costs are not worked out yet makes profit unknown until the background sweep has done it.
 */
export class PriceChangesService {
  constructor(
    private readonly repository: PriceReads = new PriceChangesRepository(),
    private readonly inventory: InventoryReads = new InventoryRepository(),
    private readonly ads: {
      scope: Pick<UnifiedAdvertisingScopeService, 'resolve'>;
      spend: Pick<UnifiedProductAdsRepository, 'exactDailySpend'>;
    } = { scope: unifiedAdvertisingScopeService, spend: new UnifiedProductAdsRepository() },
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(storeId: string, query: PriceChangesQuery) {
    const [context, courierConnected] = await Promise.all([this.context(storeId, query.days), this.inventory.courierConnected(storeId)]);
    const fromOrders = await this.changesFromOrders(context, query.productId);
    const { items, total } = await this.changes(context, fromOrders, { productId: query.productId, offset: (query.page - 1) * query.limit, limit: query.limit });
    const evaluated = await this.evaluate(context, items, fromOrders);
    return {
      currency: context.currency,
      recordingSince: context.recordingSince?.toISOString() ?? null,
      courier: courierConnected
        ? { connected: true, note: 'Sales count from the moment they are ordered. A parcel the customer refused still counts as sold until Shopify shows it as cancelled or refunded.' }
        : { connected: false, note: 'Sales are assumed at order creation.' },
      items: evaluated.map(({ currentPrice: _currentPrice, ...item }) => item),
      pagination: { page: query.page, limit: query.limit, total },
    };
  }

  /** The newest changes with the price each variant has now, for the Advisor. */
  async recent(storeId: string, days: number, max: number) {
    const context = await this.context(storeId, days);
    const fromOrders = await this.changesFromOrders(context);
    const { items } = await this.changes(context, fromOrders, { offset: 0, limit: max });
    const evaluated = [];
    for (let i = 0; i < items.length; i += EVALUATE_BATCH) evaluated.push(...(await this.evaluate(context, items.slice(i, i + EVALUATE_BATCH), fromOrders)));
    return { currency: context.currency, items: evaluated };
  }

  private async context(storeId: string, days: number): Promise<Context> {
    const [store, recordingSince] = await Promise.all([this.inventory.storeSettings(storeId), this.repository.recordingSince(storeId)]);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    return { storeId, currency: store.currencyCode, timezone: store.ianaTimezone, today, from: addDateDays(today, -days), recordingSince };
  }

  /**
   * Changes from before recording started, read from past orders, with the earlier ones a window may need. Orders shortly after
   * the start are read too, because they can confirm a price that began before it.
   */
  private async changesFromOrders(c: Context, productId?: string): Promise<PriceChange[]> {
    const { maxWindowDays, detectionLookbackDays, sameChangeDays } = PRICE_CHANGE_CONFIG;
    const recordingDay = c.recordingSince ? storeDate(c.recordingSince, c.timezone) : null;
    if (recordingDay !== null && recordingDay <= addDateDays(c.from, -maxWindowDays - 1)) return [];
    const lastDay = recordingDay === null ? c.today : [addDateDays(recordingDay, maxWindowDays), c.today].sort()[0]!;
    const { rows, capped } = await this.repository.orderPrices({
      storeId: c.storeId, timezone: c.timezone, currency: c.currency, productId,
      from: startOfStoreDate(addDateDays(c.from, -maxWindowDays - detectionLookbackDays), c.timezone),
      to: startOfStoreDate(addDateDays(lastDay, 1), c.timezone),
    });
    if (capped) logger.info({ storeId: c.storeId, limit: ORDER_PRICE_VARIANT_LIMIT }, 'Older price changes were read for the most ordered variants only');
    const found = detectOrderPriceChanges(rows).filter((change) => recordingDay === null || change.changedOn < recordingDay);
    if (found.length === 0) return [];
    const earliest = found.reduce((min, f) => (f.changedOn < min ? f.changedOn : min), found[0]!.changedOn);
    const recorded = await this.repository.recordedForProducts({ ...c, from: startOfStoreDate(addDateDays(earliest, -sameChangeDays), c.timezone), productIds: [...new Set(found.map((f) => f.productId))] });
    return withoutRecorded(found, recorded).sort(newestFirst);
  }

  /** One page: recorded changes first, then the older ones read from orders, which all come before recording started. */
  private async changes(c: Context, fromOrders: readonly PriceChange[], page: { productId?: string | undefined; offset: number; limit: number }) {
    const recorded = await this.repository.recordedPage({ ...c, from: startOfStoreDate(c.from, c.timezone), ...page });
    const older = fromOrders.filter((change) => change.changedOn >= c.from);
    const start = Math.max(0, page.offset - recorded.total);
    const room = page.limit - recorded.items.length;
    return { total: recorded.total + older.length, items: [...recorded.items, ...older.slice(start, start + room)] };
  }

  private async evaluate(c: Context, changes: readonly PriceChange[], fromOrders: readonly PriceChange[]) {
    if (changes.length === 0) return [];
    const productIds = [...new Set(changes.map((x) => x.productId))];
    const variantIds = [...new Set(changes.map((x) => x.variantId))];
    const lastCompleteDay = addDateDays(c.today, -1);
    const earliestChange = changes.reduce((min, x) => (x.changedOn < min ? x.changedOn : min), changes[0]!.changedOn);
    const [recorded, variants, firstOrderAt] = await Promise.all([
      this.repository.recordedForProducts({ ...c, from: startOfStoreDate(addDateDays(earliestChange, -PRICE_CHANGE_CONFIG.maxWindowDays - 1), c.timezone), productIds }),
      this.repository.variants(c.storeId, variantIds),
      this.repository.firstOrderAt(c.storeId),
    ]);
    const products = new Set(productIds);
    const neighbours = [...recorded, ...fromOrders.filter((x) => products.has(x.productId))];
    const neighboursByProduct = new Map<string, PriceChange[]>();
    for (const n of neighbours) neighboursByProduct.set(n.productId, [...(neighboursByProduct.get(n.productId) ?? []), n]);
    const windows = changes.map((change) =>
      priceChangeWindow(change.changedOn, lastCompleteDay, (neighboursByProduct.get(change.productId) ?? []).filter((n) => n.variantId === change.variantId).map((n) => n.changedOn)),
    );
    const variantById = new Map(variants.map((v) => [v.id, v]));
    const facts = await this.facts(c, windows, variants, productIds);
    const firstOrderDay = firstOrderAt ? storeDate(firstOrderAt, c.timezone) : null;

    return changes.flatMap((change, index) => {
      const variant = variantById.get(change.variantId);
      if (!variant) return [];
      const window = windows[index]!;
      const createdDay = variant.shopifyCreatedAt ? storeDate(variant.shopifyCreatedAt, c.timezone) : null;
      const result = evaluatePriceChange({
        change, window, currency: c.currency,
        days: facts.days.get(change.variantId) ?? new Map<string, VariantDay>(),
        outOfStock: facts.outOfStock(change.variantId, window),
        firstSaleDay: [createdDay, firstOrderDay].filter((d): d is string => d !== null).sort().at(-1) ?? null,
        adSpend: facts.adSpend === null ? null : (facts.adSpend.get(change.productId) ?? new Map<string, number>()),
        otherUnits: facts.otherUnits(change.productId),
        siblingChangeDays: (neighboursByProduct.get(change.productId) ?? []).filter((n) => n.variantId !== change.variantId),
      });
      return [{
        id: change.id, variantId: change.variantId, productId: change.productId,
        productTitle: variant.product.title, variantTitle: variant.title === 'Default Title' ? null : variant.title,
        ...result,
        currentPrice: variant.deletedAt || variant.price === null ? null : Number(variant.price),
      }];
    });
  }

  /** Everything the windows of one batch need, read once over the days they cover together. */
  private async facts(c: Context, windows: readonly PriceChangeWindow[], variants: Awaited<ReturnType<PriceReads['variants']>>, productIds: string[]) {
    const open = windows.filter((w) => w.days > 0);
    if (open.length === 0) {
      return { days: new Map<string, Map<string, VariantDay>>(), adSpend: null, outOfStock: () => new Set<string>(), otherUnits: () => new Map<string, number>() };
    }
    const from = open.map((w) => w.before.from).sort()[0]!;
    const to = open.map((w) => w.after.to).sort().at(-1)!;
    const span = dateWindow(from, to, c.timezone);
    const range = { storeId: c.storeId, timezone: c.timezone, from: span.instantFrom, to: span.instantTo };
    const variantIds = variants.map((v) => v.id);
    const stockItems = new Map(variants.flatMap((v) => (v.inventoryItem && v.inventoryItem.tracked && !v.inventoryItem.deletedAt ? [[v.id, v.inventoryItem.id] as const] : [])));
    const [demand, economics, units, locations, snapshots, adSpend] = await Promise.all([
      this.inventory.dailyDemand({ ...range, variantIds }),
      this.repository.variantDays({ ...range, currency: c.currency, variantIds }),
      this.repository.dailyUnits({ ...range, productIds }),
      this.inventory.locations(c.storeId),
      this.inventory.snapshotsBulk([...stockItems.values()], span.instantFrom, span.instantTo),
      this.adSpend(c, productIds, span.metaFrom, span.metaTo),
    ]);

    const days = new Map<string, Map<string, VariantDay>>();
    for (const row of demand) {
      const byDate = days.get(row.variantId) ?? new Map<string, VariantDay>();
      byDate.set(row.date, { ...(economics.get(row.variantId)?.get(row.date) ?? NOT_READY), units: row.units, refundedUnits: row.refundedUnits });
      days.set(row.variantId, byDate);
    }
    const rules = resolveLocationRules(locations);
    const storeUnits = units.get(null) ?? new Map<string, number>();
    return {
      days,
      adSpend,
      outOfStock: (variantId: string, window: PriceChangeWindow) => {
        const itemId = stockItems.get(variantId);
        if (!itemId || window.days === 0) return new Set<string>();
        const dates = windowDates(window.after.to, daysBetween(window.before.from, window.after.to) + 1, addDateDays);
        const series = dailyStockSeries({ dates, dayEnds: dates.map((d) => dateWindow(d, d, c.timezone).instantTo), snapshots: snapshots.get(itemId) ?? [], rules });
        return new Set([...dayStockStatuses(true, series)].filter(([, status]) => status === 'OUT_OF_STOCK').map(([date]) => date));
      },
      otherUnits: (productId: string) => {
        const own = units.get(productId);
        return new Map([...storeUnits].map(([date, total]) => [date, total - (own?.get(date) ?? 0)]));
      },
    };
  }

  /** Ad spend per product and day. A store without ad access still gets its price results, so a failed read only leaves ad spend out. */
  private async adSpend(c: Context, productIds: string[], from: Date, to: Date): Promise<Map<string, Map<string, number>> | null> {
    try {
      const scope = await this.ads.scope.resolve({ storeId: c.storeId, currency: c.currency });
      const rows = await this.ads.spend.exactDailySpend({ storeId: c.storeId, accountIds: scope.accounts.map((a) => a.id), currency: c.currency, productIds, from, to });
      const out = new Map<string, Map<string, number>>();
      for (const row of rows) {
        const byDate = out.get(row.productId) ?? new Map<string, number>();
        byDate.set(row.date, row.spend);
        out.set(row.productId, byDate);
      }
      return out;
    } catch (error) {
      logger.warn({ storeId: c.storeId, code: error instanceof AppError ? error.code : 'AD_SPEND_READ_FAILED' }, 'Price change results were built without ad spend');
      return null;
    }
  }
}

export const priceChangesService = new PriceChangesService();
