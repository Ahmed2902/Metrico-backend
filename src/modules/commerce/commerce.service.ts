import { isDemoData } from '../../lib/data-mode.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../errors/app-error.js';
import { SyncReadCache } from '../../lib/sync-read-cache.js';
import { addDateDays, startOfStoreDate, storeDate } from '../../lib/store-dates.js';
import { lineWorth, type TaxedLineInput } from '../shopify/index.js';
import {
  analyzeCommerce,
  type CommerceOrder,
  type CommerceVariant,
  type CommerceSnapshot,
} from './commerce.engine.js';
import { commerceRepository, type CommerceRepository } from './commerce.repository.js';

const ORDER_LIMIT = 50_000;
const VARIANT_LIMIT = 20_000;
const BATCH = 500;
const asJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const number = (value: unknown) =>
  value === null || value === undefined
    ? null
    : Number.isFinite(Number(value))
      ? Number(value)
      : null;

/**
 * The line's discount, the tax inside its price and the rounding of a full refund, from the shared rule (docs/ORDER_DISCOUNTS.md,
 * docs/SALES_WITHOUT_TAX.md). The evaluation has no line for tax, so price and discount are both taken without it, in the share
 * the line itself has: price less discount less refunds is then the same net as in Money, and the discount rate does not move.
 * The tax is 0 while the store counts sales with tax.
 */
function netLine(line: TaxedLineInput, withoutTax: boolean) {
  const { paid, net, refunded } = lineWorth(line, withoutTax);
  if (paid === null || net === null || refunded === null) return 'UNREADABLE' as const;
  const refundTax = (refund: TaxedLineInput['refundLines'][number]) => (withoutTax && line.order.taxesIncluded === true ? (number(refund.tax) ?? 0) : 0);
  const raw = line.refundLines.reduce((sum, refund) => sum + (number(refund.subtotal) ?? 0) - refundTax(refund), 0);
  const original = number(line.originalTotal) ?? 0;
  const given = original - paid.toNumber();
  const discount = withoutTax && paid.gt(0) ? given * net.div(paid).toNumber() : given;
  return { tax: withoutTax ? original - net.toNumber() - discount : 0, discount, refundRounding: refunded.toNumber() - raw, refundTax };
}

export class CommerceService {
  private ranges = new Map<string, { snapshot: CommerceSnapshot; expiresAt: number }>();
  private readonly rangeReads = new SyncReadCache('commerce:ranges:v1');
  private pending = new Map<string, Promise<CommerceSnapshot>>();

  constructor(private readonly repository: CommerceRepository = commerceRepository) {}

  async context(storeId: string) {
    const store = await this.repository.findStoreContext(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return store;
  }

  async read(storeId: string, days = 7, _fresh = false) {
    const stored = await this.repository.findEvaluation(storeId, days);
    if (stored?.snapshot) return stored.snapshot as unknown as CommerceSnapshot;
    const key = `${isDemoData() ? 'demo' : 'live'}:${storeId}:${days}`;
    const existing = this.pending.get(key);
    if (existing) return existing;
    if (this.pending.size >= 20)
      throw new AppError('Analysis is busy. Please retry shortly.', 503, 'COMMERCE_BUSY');
    const work = (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const state = await this.repository.ensureEvaluation(storeId, days);
        const snapshot = await this.evaluate(storeId, days);
        const saved = await this.repository.saveSnapshot(
          storeId,
          days,
          state.generation,
          asJson(snapshot),
        );
        if (saved.count) return snapshot;
      }
      throw new AppError(
        'Shopify data changed during evaluation. Please retry shortly.',
        503,
        'COMMERCE_DATA_CHANGED',
      );
    })().finally(() => this.pending.delete(key));
    this.pending.set(key, work);
    return work;
  }

  async evaluate(
    storeId: string,
    days: number,
    now = new Date(),
    range?: { from: string; to: string },
  ): Promise<CommerceSnapshot> {
    const store = await this.context(storeId);
    const today = storeDate(now, store.ianaTimezone);
    const comparisonFrom = range ? addDateDays(range.from, -days) : addDateDays(today, -90);
    const from = startOfStoreDate(
      comparisonFrom < addDateDays(today, -90) ? comparisonFrom : addDateDays(today, -90),
      store.ianaTimezone,
    );
    const hasAllOrders = store.shopifyConnection?.scopes.includes('read_all_orders') ?? false;
    const historyFrom = hasAllOrders ? addDateDays(today, -90) : addDateDays(today, -60);
    const history = store.shopifyConnection
      ? await this.repository.findLatestOrdersSync(store.shopifyConnection.id, true)
      : null;
    const fallbackHistory =
      !history && store.shopifyConnection
        ? await this.repository.findLatestOrdersSync(store.shopifyConnection.id, false)
        : null;
    let complete =
      store.shopifyConnection?.status === 'ACTIVE' && Boolean(history ?? fallbackHistory);
    let reason: string | null = complete
      ? null
      : 'The initial Shopify order and refund synchronization has not completed.';
    const limitations: string[] = [];
    if (!hasAllOrders)
      limitations.push(
        'Only the standard Shopify order access window is available; mature 90-day refund comparisons are unavailable.',
      );
    if (
      !store.shopifyConnection?.lastSyncedAt ||
      now.getTime() - store.shopifyConnection.lastSyncedAt.getTime() > 48 * 3_600_000
    ) {
      complete = false;
      reason = 'Shopify synchronization is stale. Check the connection and retry synchronization.';
    }
    if (range && comparisonFrom < historyFrom) {
      complete = false;
      reason = 'The selected comparison begins before the available synchronized order history.';
    }
    const orders: CommerceOrder[] = [];
    let cursor: string | undefined;
    let invalidLines = 0;
    let unreadableLines = 0;
    const rule = await this.repository.lineRule(storeId);
    const { discountNet, withoutTax } = rule;
    while (orders.length <= ORDER_LIMIT) {
      const batch = await this.repository.findOrderBatch({
        storeId,
        currencyCode: store.currencyCode,
        from,
        cursor,
        take: BATCH,
        rule,
      });
      for (const order of batch)
        orders.push({
          id: order.id,
          date: order.processedAt ?? order.shopifyCreatedAt,
          paid: ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(
            order.displayFinancialStatus ?? '',
          ),
          lines: order.lineItems.map((line) => {
            const lineRule = discountNet ? netLine({ ...line, order }, withoutTax) : null;
            if (lineRule === 'UNREADABLE') unreadableLines++;
            else if (line.refundLines.some((r) => r.quantity > 0 && r.subtotal === null)) invalidLines++;
            const allRefunded = line.refundLines.reduce((sum, r) => sum + r.quantity, 0);
            const removed = Math.max(0, line.quantity - line.currentQuantity - allRefunded);
            const quantity = Math.max(0, line.quantity - removed);
            const grossOriginal =
              // The money of a line that cannot be read stays out of the amounts, and the evaluation says it is incomplete.
              lineRule === 'UNREADABLE' ? 0 : (number(line.originalTotal) ?? (number(line.originalUnitPrice) ?? 0) * line.quantity) - (lineRule?.tax ?? 0);
            if (!discountNet && line.originalTotal === null && line.originalUnitPrice === null) invalidLines++;
            const allocations = Array.isArray(line.discountAllocations)
              ? line.discountAllocations
              : [];
            const allocated = allocations.reduce<number>((sum, raw) => {
              if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return sum;
              const money = raw.allocatedAmountSet;
              if (!money || typeof money !== 'object' || Array.isArray(money)) return sum;
              const shop = money.shopMoney;
              return (
                sum +
                (shop && typeof shop === 'object' && !Array.isArray(shop)
                  ? (number(shop.amount) ?? 0)
                  : 0)
              );
            }, 0);
            const retainedFraction = line.quantity > 0 ? quantity / line.quantity : 0;
            return {
              productId: line.productId,
              variantId: line.variantId,
              title: line.title,
              quantity,
              gross: grossOriginal * retainedFraction,
              discount:
                (lineRule === 'UNREADABLE' ? 0 : lineRule ? lineRule.discount : allocations.length > 0 ? allocated : (number(line.totalDiscount) ?? 0)) *
                retainedFraction,
              refunds: line.refundLines
                // A cent of rounding on a full refund goes to its last row, so the line comes to exactly 0 as it does in Money.
                .map((r, index) => ({
                  ...r,
                  amount: lineRule === 'UNREADABLE' ? 0 : (number(r.subtotal) ?? 0) - (lineRule ? lineRule.refundTax(r) : 0) + (lineRule && index === line.refundLines.length - 1 ? lineRule.refundRounding : 0),
                }))
                .filter(
                  (r) => !r.refund.currencyCode || r.refund.currencyCode === store.currencyCode,
                )
                .map((r) => ({
                  date: r.refund.processedAt ?? r.refund.shopifyCreatedAt ?? now,
                  units: r.quantity,
                  amount: r.amount,
                }))
                .filter((r) => r.date < now),
            };
          }),
        });
      if (batch.length < BATCH) break;
      cursor = batch.at(-1)!.id;
    }
    if (orders.length > ORDER_LIMIT) {
      complete = false;
      reason =
        'This evaluation reached the order safety limit; findings are withheld until a complete evaluation is available.';
    }
    if (invalidLines) {
      complete = false;
      reason = `${invalidLines} order lines lack prices or refund amounts needed to reconcile product sales.`;
    }
    if (unreadableLines) {
      complete = false;
      reason = `${unreadableLines} order lines could not be read after their discounts and refunds${withoutTax ? ', or have tax that is not read from Shopify yet' : ''}, so they are left out of the amounts.`;
    }
    const variants: CommerceVariant[] = [];
    cursor = undefined;
    while (variants.length <= VARIANT_LIMIT) {
      const nextCursor: string | undefined = cursor;
      const rows = await this.repository.findVariantBatch(storeId, nextCursor, BATCH);
      // Coverage uses actual ingestion timestamps. Source updatedAt may predate installation.
      const inventoryIds = rows.flatMap((r) =>
        r.inventoryItem && !r.inventoryItem.deletedAt ? [r.inventoryItem.id] : [],
      );
      // Aggregate at the database: one compact result per item, never tens of thousands of
      // raw history rows over the Supabase connection. Match store-local calendar boundaries.
      const observations = inventoryIds.length
        ? await this.repository.findInventoryObservations({
            inventoryItemIds: inventoryIds,
            timezone: store.ianaTimezone,
            from: startOfStoreDate(addDateDays(today, -29), store.ianaTimezone),
            to: startOfStoreDate(today, store.ianaTimezone),
          })
        : [];
      const historyMap = new Map(observations.map((row) => [row.inventoryItemId, row]));
      for (const row of rows) {
        const inventoryItem = row.inventoryItem?.deletedAt ? null : row.inventoryItem;
        const levels =
          inventoryItem?.currentLevels.filter(
            (l) =>
              l.location.isActive &&
              !l.location.deletedAt &&
              l.location.fulfillsOnlineOrders === true,
          ) ?? [];
        const times = levels.map((l) => l.lastReconciledAt?.getTime() ?? 0);
        const h = inventoryItem ? historyMap.get(inventoryItem.id) : undefined;
        variants.push({
          id: row.id,
          productId: row.productId,
          title: row.title,
          productTitle: row.product.title,
          active: row.product.status === 'ACTIVE' && row.product.deletedAt === null,
          tracked: inventoryItem?.tracked ?? false,
          backorders: row.inventoryPolicy === 'CONTINUE',
          availableForSale: row.availableForSale,
          available: levels.length ? levels.reduce((sum, l) => sum + l.available, 0) : null,
          freshAt: times.length && Math.min(...times) > 0 ? new Date(Math.min(...times)) : null,
          observedSince: h?.since ?? null,
          historyDays: Number(h?.historyDays ?? 0),
          inStockDays: Number(h?.inStockDays ?? 0),
        });
      }
      if (rows.length < BATCH) break;
      cursor = rows.at(-1)!.id;
    }
    if (variants.length > VARIANT_LIMIT) {
      complete = false;
      reason = 'This evaluation reached the variant safety limit; findings are withheld.';
    }
    return analyzeCommerce({
      now,
      days,
      timezone: store.ianaTimezone,
      currency: store.currencyCode,
      orders,
      variants,
      complete,
      reason,
      historyFrom,
      limitations,
      range,
    });
  }

  async rangeFindings(storeId: string, from: string, to: string, _fresh = false) {
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
    const context = await this.context(storeId);
    if (
      !Number.isFinite(days) ||
      days < 1 ||
      days > 365 ||
      to > storeDate(new Date(), context.ianaTimezone)
    )
      throw new AppError(
        'Choose valid dates, up to 365 days, ending today or earlier.',
        400,
        'INVALID_COMMERCE_RANGE',
      );
    const key = `${isDemoData() ? 'demo' : 'live'}:${storeId}:${from}:${to}`;
    const snapshot = await this.rangeReads.run(
      key,
      () => this.evaluate(storeId, days, new Date(), { from, to }),
      { versionScope: storeId },
    );
    if (this.ranges.size >= 100) this.ranges.delete(this.ranges.keys().next().value!);
    this.ranges.set(key, { snapshot, expiresAt: Number.POSITIVE_INFINITY });
    return this.withFindingStates(storeId, snapshot);
  }

  async findings(storeId: string, days = 7) {
    const snapshot = await this.read(storeId, days);
    return this.withFindingStates(storeId, snapshot);
  }

  private async withFindingStates(storeId: string, snapshot: CommerceSnapshot) {
    const states = await this.repository.findFindingStates(storeId);
    const stateMap = new Map(states.map((s) => [s.occurrenceKey, s.state]));
    return {
      ...snapshot,
      findings: snapshot.findings.map((f) => ({
        ...f,
        state: stateMap.get(`commerce:v1:${f.key}`) ?? 'OPEN',
      })),
    };
  }

  async updateFinding(
    storeId: string,
    key: string,
    state: 'OPEN' | 'REVIEWED' | 'DISMISSED' | 'RESOLVED',
  ) {
    const evaluations = [
      ...(await Promise.all([this.read(storeId, 7), this.read(storeId, 28)])),
      ...[...this.ranges.entries()]
        .filter(([key, value]) => key.startsWith(`${storeId}:`) && value.expiresAt > Date.now())
        .map(([, value]) => value.snapshot),
    ];
    if (!evaluations.some((s) => s.findings.some((f) => f.key === key)))
      throw new AppError('Finding not found in the current evaluation', 404, 'FINDING_NOT_FOUND');
    return this.repository.upsertFindingState(storeId, key, state);
  }

  async briefs(storeId: string) {
    return {
      items: await this.repository.listBriefs(storeId),
    };
  }

  async processDue() {
    const now = new Date();
    const stores = await this.repository.findDueStores(now);
    for (const store of stores) {
      for (const days of [7, 28]) {
        await this.repository.ensureEvaluation(store.id, days);
        const claim = await this.repository.claimEvaluation(store.id, days, now);
        if (!claim.count) continue;
        try {
          await this.read(store.id, days, true);
        } catch (error) {
          await this.repository.releaseClaim(store.id, days, now);
          throw error;
        }
      }
      const today = storeDate(now, store.ianaTimezone);
      const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
      const week = addDateDays(today, -(weekday === 0 ? 6 : weekday - 1) - 7);
      const existing = await this.repository.briefExists(store.id, week);
      if (!existing) {
        const asOf = startOfStoreDate(addDateDays(week, 7), store.ianaTimezone);
        const snapshot = await this.evaluate(store.id, 7, asOf);
        snapshot.generatedAt = new Date().toISOString();
        snapshot.methodology.push(
          'Historical sales reflect the latest synchronized order state. Current inventory is not backdated; later order edits cannot be reconstructed as of an earlier instant.',
        );
        if (snapshot.readiness.complete)
          await this.repository.saveBrief(store.id, week, asJson(snapshot));
      }
    }
    return { stores: stores.length };
  }
}

export const commerceService = new CommerceService();
