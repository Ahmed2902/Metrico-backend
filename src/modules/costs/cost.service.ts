import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { resolveOrderCosts, summariseCoverage, type ItemRow, type ResolvedOrderCosts } from './cost-resolver.js';
import {
  CostRepository,
  toCostLine,
  type ItemVersionRow,
} from './cost.repository.js';
import type { CogsOverrideInput, CostItemCreateInput, CostItemVersionInput } from './cost.schema.js';

const PAGE = 500;
const MAX_ORDERS_FOR_COVERAGE = 50_000;

const overlaps = (a: { effectiveFrom: Date; effectiveUntil: Date | null }, b: { effectiveFrom: Date; effectiveUntil: Date | null }) =>
  a.effectiveFrom.getTime() < (b.effectiveUntil?.getTime() ?? Infinity) && b.effectiveFrom.getTime() < (a.effectiveUntil?.getTime() ?? Infinity);

export class CostService {
  constructor(
    private readonly repository: CostRepository = new CostRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async store(storeId: string) {
    const store = await this.repository.storeCurrency(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return store;
  }

  // --- COGS overrides ---------------------------------------------------------------------------------------------

  listOverrides(storeId: string, filter: { scopeType?: 'PRODUCT' | 'VARIANT'; scopeId?: string }) {
    return this.repository.listOverrides(storeId, filter);
  }

  /**
   * Sets a new unit cost for a product or variant from `effectiveFrom` on. The version before it is closed at that
   * moment, not edited, so orders placed earlier keep the cost they had. A start at or before the current version's start
   * is refused: use a later date, or end the current cost first.
   */
  async setOverride(storeId: string, userId: string | null, input: CogsOverrideInput) {
    const store = await this.store(storeId);
    if (!(await this.repository.scopeExists(storeId, input.scopeType, input.scopeId)))
      throw new AppError(`That ${input.scopeType.toLowerCase()} is not in this store`, 404, 'COST_SCOPE_NOT_FOUND');
    const effectiveFrom = input.effectiveFrom ?? this.now();
    const latest = await this.repository.latestOverride(storeId, input.scopeType, input.scopeId);
    if (latest && effectiveFrom.getTime() <= latest.effectiveFrom.getTime())
      throw new AppError('A new cost must start after the current one started', 409, 'COST_VERSION_ORDER');
    if (latest?.effectiveUntil && effectiveFrom.getTime() < latest.effectiveUntil.getTime())
      throw new AppError('That date falls inside a period that already has a cost', 409, 'COST_VERSION_OVERLAP');
    const close = latest && (latest.effectiveUntil === null || latest.effectiveUntil.getTime() > effectiveFrom.getTime()) ? latest.id : null;
    return this.repository.appendOverride(
      storeId,
      {
        scopeType: input.scopeType,
        scopeId: input.scopeId,
        amount: input.amount,
        currencyCode: input.currencyCode ?? store.currencyCode,
        effectiveFrom,
        note: input.note,
        createdByUserId: userId,
      },
      close,
    );
  }

  /** Ends an override so the Shopify cost applies again from then on. */
  async endOverride(storeId: string, id: string, effectiveUntil?: Date) {
    const row = await this.repository.findOverride(storeId, id);
    if (!row) throw new AppError('Cost override not found', 404, 'COST_NOT_FOUND');
    const until = effectiveUntil ?? this.now();
    if (until.getTime() <= row.effectiveFrom.getTime()) throw new AppError('The end must be after the start', 400, 'COST_BAD_RANGE');
    if (row.effectiveUntil && row.effectiveUntil.getTime() <= until.getTime()) throw new AppError('That cost has already ended', 409, 'COST_ALREADY_ENDED');
    return this.repository.endOverride(id, until);
  }

  // --- custom items -----------------------------------------------------------------------------------------------

  listItems(storeId: string) {
    return this.repository.listItemHeads(storeId);
  }

  async itemHistory(storeId: string, itemKey: string) {
    const history = await this.repository.itemHistory(storeId, itemKey);
    if (history.length === 0) throw new AppError('Cost item not found', 404, 'COST_NOT_FOUND');
    return history;
  }

  /**
   * Items with different names are additive: a box and embroidery both apply. Two items with the same name and scope
   * must not overlap in time (otherwise one cost would count twice): the second is refused.
   */
  async createItem(storeId: string, userId: string | null, input: CostItemCreateInput) {
    const store = await this.store(storeId);
    if (input.scopeId && !(await this.repository.scopeExists(storeId, input.scopeType, input.scopeId)))
      throw new AppError(`That ${input.scopeType.toLowerCase()} is not in this store`, 404, 'COST_SCOPE_NOT_FOUND');
    const effectiveFrom = input.effectiveFrom ?? this.now();
    const effectiveUntil = input.effectiveUntil ?? null;
    if (effectiveUntil && effectiveUntil.getTime() <= effectiveFrom.getTime()) throw new AppError('The end must be after the start', 400, 'COST_BAD_RANGE');
    const same = await this.repository.sameNameAndScope(storeId, input.name, input.scopeType, input.scopeId ?? null);
    if (same.some((row) => overlaps(row, { effectiveFrom, effectiveUntil })))
      throw new AppError(`A cost called "${input.name}" with this scope already applies in that period`, 409, 'COST_ITEM_OVERLAP');
    return this.repository.createItem(storeId, {
      name: input.name,
      category: input.category,
      basis: input.basis,
      amount: input.amount,
      currencyCode: input.basis === 'PERCENT_OF_REVENUE' ? null : (input.currencyCode ?? store.currencyCode),
      scopeType: input.scopeType,
      scopeId: input.scopeId ?? null,
      effectiveFrom,
      effectiveUntil,
      notes: input.notes ?? null,
      createdByUserId: userId,
    });
  }

  /** A change is a new version that starts at `effectiveFrom` (default now); the previous version stops there. */
  async newItemVersion(storeId: string, userId: string | null, itemKey: string, input: CostItemVersionInput) {
    const store = await this.store(storeId);
    const history = await this.itemHistory(storeId, itemKey);
    const head = history[history.length - 1]!;
    const effectiveFrom = input.effectiveFrom ?? this.now();
    if (effectiveFrom.getTime() <= head.effectiveFrom.getTime())
      throw new AppError('A new version must start after the current one started', 409, 'COST_VERSION_ORDER');
    const basis = input.basis ?? head.basis;
    const amount = input.amount ?? head.amount;
    if (basis === 'PERCENT_OF_REVENUE' && amount > 100) throw new AppError('A percentage is between 0 and 100', 400, 'VALIDATION_ERROR');
    const closeAt = head.effectiveUntil === null || head.effectiveUntil.getTime() > effectiveFrom.getTime() ? effectiveFrom : null;
    return this.repository.appendItemVersion(
      storeId,
      head,
      {
        name: head.name,
        category: head.category,
        basis,
        amount,
        currencyCode: basis === 'PERCENT_OF_REVENUE' ? null : (input.currencyCode ?? head.currencyCode ?? store.currencyCode),
        scopeType: head.scopeType,
        scopeId: head.scopeId,
        effectiveFrom,
        effectiveUntil: null,
        notes: input.notes ?? head.notes,
        createdByUserId: userId,
      },
      closeAt,
    );
  }

  async endItem(storeId: string, itemKey: string, effectiveUntil?: Date) {
    const history = await this.itemHistory(storeId, itemKey);
    const head: ItemVersionRow = history[history.length - 1]!;
    const until = effectiveUntil ?? this.now();
    if (until.getTime() <= head.effectiveFrom.getTime()) throw new AppError('The end must be after the start', 400, 'COST_BAD_RANGE');
    if (head.effectiveUntil && head.effectiveUntil.getTime() <= until.getTime()) throw new AppError('That cost has already ended', 409, 'COST_ALREADY_ENDED');
    return this.repository.endItem(head.id, until);
  }

  // --- resolving --------------------------------------------------------------------------------------------------

  /** Resolves a batch of orders. The cost rows are loaded once for the whole batch. */
  private async resolveBatch(
    storeId: string,
    storeCurrency: string,
    orders: Array<{ id: string; shopifyCreatedAt: Date; currencyCode: string | null; lineItems: Parameters<typeof toCostLine>[0][] }>,
  ): Promise<Array<{ orderId: string; costs: ResolvedOrderCosts }>> {
    const variantIds = [...new Set(orders.flatMap((o) => o.lineItems.flatMap((l) => (l.variantId ? [l.variantId] : []))))];
    const productIds = [...new Set(orders.flatMap((o) => o.lineItems.flatMap((l) => (l.productId ? [l.productId] : []))))];
    const [collections, shopifyCosts, manualVariant, overrides, items] = await Promise.all([
      this.repository.collectionsByProduct(productIds),
      this.repository.shopifyCosts(variantIds),
      this.repository.manualVariantCosts(variantIds),
      this.repository.overridesFor(storeId, productIds, variantIds),
      this.repository.allItems(storeId),
    ]);
    const allOverrides = [...overrides, ...manualVariant];
    return orders.map((order) => ({
      orderId: order.id,
      costs: resolveOrderCosts({
        orderDate: order.shopifyCreatedAt,
        currency: order.currencyCode ?? storeCurrency,
        lines: order.lineItems.map((line) => toCostLine(line, collections)),
        shopifyCosts,
        overrides: allOverrides,
        items: items as ItemRow[],
      }),
    }));
  }

  /** Every cost that applies to one order, line by line, with its source and the version used. */
  async orderCosts(storeId: string, orderId: string) {
    const store = await this.store(storeId);
    const order = await this.repository.orderWithLines(storeId, orderId);
    if (!order) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');
    const [resolved] = await this.resolveBatch(storeId, store.currencyCode, [order]);
    return { orderId, orderDate: order.shopifyCreatedAt, ...resolved!.costs };
  }

  /** Share of units and orders in the range whose COGS is known. */
  async coverage(storeId: string, range: { from?: string; to?: string; days: number }) {
    const store = await this.store(storeId);
    const today = storeDate(this.now(), store.ianaTimezone);
    const from = range.from ?? addDateDays(today, -(range.days - 1));
    const to = range.to ?? today;
    const window = dateWindow(from, to, store.ianaTimezone);

    const resolved: ResolvedOrderCosts[] = [];
    let cursor: string | undefined;
    let truncated = false;
    for (;;) {
      const page = await this.repository.ordersWithLines(storeId, window.instantFrom, window.instantTo, PAGE, cursor);
      if (page.length === 0) break;
      const batch = await this.resolveBatch(storeId, store.currencyCode, page);
      resolved.push(...batch.map((b) => b.costs));
      cursor = page[page.length - 1]!.id;
      if (resolved.length >= MAX_ORDERS_FOR_COVERAGE) {
        truncated = true;
        break;
      }
      if (page.length < PAGE) break;
    }
    return { range: { from, to, timezone: store.ianaTimezone }, ...summariseCoverage(resolved), truncated };
  }
}

export const costService = new CostService();
