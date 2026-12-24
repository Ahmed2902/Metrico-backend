import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { logger } from '../../lib/logger.js';
import { addDateDays, dateWindow, startOfStoreDate, storeDate } from '../../lib/store-dates.js';
import { unifiedAdvertisingScopeService, type UnifiedAdvertisingScopeService } from '../advertising/index.js';
import { UnifiedProductAdsRepository, type ExactProductSpend } from '../intelligence/index.js';
import { InventoryRepository, dailyStockSeries, dayStockStatuses, resolveLocationRules, windowDates } from '../inventory/index.js';
import {
  PRICE_CHANGE_CONFIG,
  daysBetween,
  detectOrderPriceChanges,
  evaluatePriceChange,
  newestFirst,
  priceChangeWindow,
  withoutExplained,
  withoutRecorded,
  type DetectedPriceChanges,
  type OrderOutcomeDay,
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
type PriceReads = Pick<PriceChangesRepository, 'recordingSince' | 'firstOrderAt' | 'recordedPage' | 'recordedForProducts' | 'orderPrices' | 'variants' | 'variantDays' | 'orderOutcomes' | 'dailyUnits'>;

interface Context {
  storeId: string;
  currency: string;
  timezone: string;
  today: string;
  from: string;
  /** The store day recording started. Null when nothing is recorded yet. */
  recordingDay: string | null;
  courierConnected: boolean;
}

const NOTHING_DETECTED: DetectedPriceChanges = { changes: [], unclear: [] };

/** Units without economics for the day (an order that arrived between the two reads): still being prepared, never zero profit. */
const NOT_READY = { netRevenue: null, profit: null, pendingLines: 1, revenueUnknownLines: 0, costUnknownLines: 0, unplacedRefundLines: 0, listTotal: null, discountTotal: null };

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
    const context = await this.context(storeId, query.days);
    const fromOrders = await this.changesFromOrders(context, query.productId);
    const { items, total } = await this.changes(context, fromOrders, { productId: query.productId, offset: (query.page - 1) * query.limit, limit: query.limit });
    const evaluated = await this.evaluate(context, items, fromOrders);
    return {
      currency: context.currency,
      recordingSince: context.recordingDay,
      courier: context.courierConnected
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
    const [store, recordingSince, courierConnected] = await Promise.all([this.inventory.storeSettings(storeId), this.repository.recordingSince(storeId), this.inventory.courierConnected(storeId)]);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    return { storeId, currency: store.currencyCode, timezone: store.ianaTimezone, today, from: addDateDays(today, -days), recordingDay: recordingSince ? storeDate(recordingSince, store.ianaTimezone) : null, courierConnected };
  }

  /**
   * Changes from before recording started, read from past orders, with the earlier ones a window may need. The day recording
   * started counts too: a price that changed that morning was already the new one when recording began. Orders shortly after the
   * start are read as well, because they can confirm a price that began before it.
   */
  private async changesFromOrders(c: Context, productId?: string): Promise<DetectedPriceChanges> {
    const { maxWindowDays, detectionLookbackDays, sameChangeDays } = PRICE_CHANGE_CONFIG;
    const { recordingDay } = c;
    if (recordingDay !== null && recordingDay <= addDateDays(c.from, -maxWindowDays - 1)) return NOTHING_DETECTED;
    const lastDay = recordingDay === null ? c.today : [addDateDays(recordingDay, maxWindowDays), c.today].sort()[0]!;
    const { rows, capped } = await this.repository.orderPrices({
      storeId: c.storeId, timezone: c.timezone, currency: c.currency, productId,
      from: startOfStoreDate(addDateDays(c.from, -maxWindowDays - detectionLookbackDays), c.timezone),
      to: startOfStoreDate(addDateDays(lastDay, 1), c.timezone),
    });
    if (capped) logger.info({ storeId: c.storeId, limit: ORDER_PRICE_VARIANT_LIMIT }, 'Older price changes were read for the most ordered variants only');
    const detected = detectOrderPriceChanges(rows);
    const beforeRecording = (change: { changedOn: string }) => recordingDay === null || change.changedOn <= recordingDay;
    const found = detected.changes.filter(beforeRecording);
    const unclear = detected.unclear.filter(beforeRecording);
    // Shopify may have recorded the same change, or the one that happened in a gap between two orders.
    const checked = [...found, ...unclear.filter((u) => u.gap)];
    if (checked.length === 0) return { changes: [], unclear };
    const earliest = checked.reduce((min, f) => (f.changedOn < min ? f.changedOn : min), checked[0]!.changedOn);
    const recorded = await this.repository.recordedForProducts({ ...c, from: startOfStoreDate(addDateDays(earliest, -sameChangeDays), c.timezone), productIds: [...new Set(checked.map((f) => f.productId))] });
    return { changes: withoutRecorded(found, recorded).sort(newestFirst), unclear: withoutExplained(unclear, recorded) };
  }

  /** One page: recorded changes first, then the older ones read from orders, which come before it or on its first day. */
  private async changes(c: Context, fromOrders: DetectedPriceChanges, page: { productId?: string | undefined; offset: number; limit: number }) {
    const recorded = await this.repository.recordedPage({ ...c, from: startOfStoreDate(c.from, c.timezone), ...page });
    const older = fromOrders.changes.filter((change) => change.changedOn >= c.from);
    const start = Math.max(0, page.offset - recorded.total);
    const room = page.limit - recorded.items.length;
    return { total: recorded.total + older.length, items: [...recorded.items, ...older.slice(start, start + room)] };
  }

  private async evaluate(c: Context, changes: readonly PriceChange[], fromOrders: DetectedPriceChanges) {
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
    const neighboursByProduct = new Map<string, PriceChange[]>();
    for (const n of [...recorded, ...fromOrders.changes]) {
      if (!products.has(n.productId)) continue;
      const list = neighboursByProduct.get(n.productId);
      if (list) list.push(n);
      else neighboursByProduct.set(n.productId, [n]);
    }
    const changeDays = new Map<string, string[]>(variantIds.map((id) => [id, []]));
    for (const n of [...recorded, ...fromOrders.changes, ...fromOrders.unclear]) changeDays.get(n.variantId)?.push(n.changedOn);
    const windows = changes.map((change) => priceChangeWindow(change.changedOn, lastCompleteDay, changeDays.get(change.variantId) ?? []));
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
        outcomes: facts.outcomes.get(change.variantId) ?? new Map<string, OrderOutcomeDay>(),
        outOfStock: facts.outOfStock(change.variantId, window),
        firstSaleDay: [createdDay, firstOrderDay].filter((d): d is string => d !== null).sort().at(-1) ?? null,
        lastSaleDay: variant.deletedAt ? storeDate(variant.deletedAt, c.timezone) : null,
        firstOrderDay,
        adSpend: facts.adSpend(change.productId, window),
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
      return { days: new Map<string, Map<string, VariantDay>>(), outcomes: new Map<string, Map<string, OrderOutcomeDay>>(), adSpend: () => null, outOfStock: () => new Set<string>(), otherUnits: () => new Map<string, number>() };
    }
    const from = open.map((w) => w.before.from).sort()[0]!;
    const to = open.map((w) => w.after.to).sort().at(-1)!;
    const span = dateWindow(from, to, c.timezone);
    const range = { storeId: c.storeId, timezone: c.timezone, from: span.instantFrom, to: span.instantTo };
    const variantIds = variants.map((v) => v.id);
    // Shopify keeps selling a variant whose policy is CONTINUE at zero stock, so its stock never takes a day away.
    const stockItems = new Map(variants.flatMap((v) => (v.inventoryPolicy !== 'CONTINUE' && v.inventoryItem && v.inventoryItem.tracked && !v.inventoryItem.deletedAt ? [[v.id, v.inventoryItem.id] as const] : [])));
    const [demand, economics, outcomes, units, locations, snapshots, adSpend] = await Promise.all([
      this.inventory.dailyDemand({ ...range, variantIds }),
      this.repository.variantDays({ ...range, currency: c.currency, variantIds }),
      this.repository.orderOutcomes({ ...range, variantIds, courierConnected: c.courierConnected }),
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
      outcomes,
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

  /**
   * Ad spend of a product per day over one window, or null when it is not known. Missing ad results are not zero spend: every
   * account with an ad for the product must have results from the first day of the window on, written after its last day ended.
   * Spend from an account that is not in scope or not in the store currency makes it unknown too. A store without ad access
   * still gets its price results.
   */
  private async adSpend(c: Context, productIds: string[], from: Date, to: Date): Promise<(productId: string, window: PriceChangeWindow) => Map<string, number> | null> {
    let spend: ExactProductSpend;
    let accounts: Map<string, { timezone: string | null }>;
    try {
      const scope = await this.ads.scope.resolve({ storeId: c.storeId, currency: c.currency });
      accounts = new Map(scope.accounts.map((a) => [a.id, a]));
      spend = await this.ads.spend.exactDailySpend({ storeId: c.storeId, productIds, from, to });
    } catch (error) {
      logger.warn({ storeId: c.storeId, code: error instanceof AppError ? error.code : 'AD_SPEND_READ_FAILED' }, 'Price change results were built without ad spend');
      return () => null;
    }
    const covers = (account: ExactProductSpend['accounts'][number], window: PriceChangeWindow) =>
      account.firstDay !== null && account.firstDay <= window.before.from
      && account.lastSyncedAt !== null && account.lastSyncedAt > endOfDay(window.after.to, accounts.get(account.accountId)?.timezone, c.timezone);
    return (productId, window) => {
      const rows = spend.rows.filter((r) => r.productId === productId && r.date >= window.before.from && r.date <= window.after.to);
      if (rows.some((r) => r.spend > 0 && (r.currency !== c.currency || !accounts.has(r.accountId)))) return null;
      if (spend.accounts.some((a) => a.productId === productId && accounts.has(a.accountId) && !covers(a, window))) return null;
      const byDate = new Map<string, number>();
      for (const row of rows) byDate.set(row.date, (byDate.get(row.date) ?? 0) + row.spend);
      return byDate;
    };
  }
}

/** The last instant of an ad account's day. Platforms report by the account's time zone; one we cannot read falls back to the store's. */
function endOfDay(date: string, timezone: string | null | undefined, storeTimezone: string): Date {
  try {
    return dateWindow(date, date, timezone || storeTimezone).instantTo;
  } catch {
    return dateWindow(date, date, storeTimezone).instantTo;
  }
}

export const priceChangesService = new PriceChangesService();
