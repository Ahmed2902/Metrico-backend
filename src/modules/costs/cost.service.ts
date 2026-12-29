import { randomUUID } from 'node:crypto';
import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { resolveOrderCosts, summariseCoverage, type CostSource, type ItemRow, type ResolvedOrderCosts } from './cost-resolver.js';
import {
  CostRepository,
  toCostLine,
  type ItemVersionRow,
} from './cost.repository.js';
import { billTotal, expenseCost } from './fee-vat.js';
import { purchaseCostRows } from './purchase-cost.js';
import { parseBulkNote, planBulkPercent } from './bulk-cost.js';
import type { BulkPercentInput, CogsOverrideInput, CostItemCreateInput, CostItemVersionInput } from './cost.schema.js';

const PAGE = 500;
/** Unit costs keep six decimals, as they are stored. */
const UNIT = 1_000_000;
const MAX_VARIANTS_LISTED = 10_000;
const MAX_BULK = 2_000;
const MAX_ORDERS_FOR_COVERAGE = 50_000;

const overlaps = (a: { effectiveFrom: Date; effectiveUntil: Date | null }, b: { effectiveFrom: Date; effectiveUntil: Date | null }) =>
  a.effectiveFrom.getTime() < (b.effectiveUntil?.getTime() ?? Infinity) && b.effectiveFrom.getTime() < (a.effectiveUntil?.getTime() ?? Infinity);

export interface UnitCost {
  status: 'KNOWN' | 'UNKNOWN';
  /** Unit COGS plus per-unit custom COGS items, in the store currency. Null when Unknown. */
  unitCost: number | null;
  baseCost: number | null;
  /** The base cost as it was entered, whatever is said about its VAT. */
  enteredCost?: number | null;
  /** What the supplier is paid for one unit, VAT included when the merchant said the rate. */
  paidCost?: number | null;
  customCost: number;
  customItems: Array<{ itemKey: string; name: string; amount: number }>;
  currency: string;
  source: CostSource | null;
  versionId: string | null;
  reason: 'NO_COST' | 'CURRENCY_MISMATCH' | 'NO_REVENUE' | 'NO_VARIANT' | 'CUSTOM_COST_UNKNOWN' | null;
}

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

  /** What VAT the merchant said is in unit costs. Null: not said. */
  async unitCostVat(storeId: string): Promise<{ vatPercent: number | null; vatOnTop: boolean }> {
    const { unitCostVatPercent, unitCostVatOnTop } = await this.store(storeId);
    return { vatPercent: unitCostVatPercent === null ? null : Number(unitCostVatPercent), vatOnTop: unitCostVatOnTop };
  }

  setUnitCostVat(storeId: string, { vatPercent, vatOnTop }: { vatPercent: number | null; vatOnTop: boolean }) {
    return this.repository.setCostVat(storeId, { unitCostVatPercent: vatPercent, unitCostVatOnTop: vatPercent ? vatOnTop : false });
  }

  /** Does the business get back the VAT it pays? Null: not said. */
  setGetsVatBack(storeId: string, getsVatBack: boolean | null) {
    return this.repository.setCostVat(storeId, { getsVatBack });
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

  /** The cost rows that could apply to these variants and products, loaded once. Orders and stock valuation both resolve from these. */
  private async resolverInputs(storeId: string, variantIds: string[], productIds: string[]) {
    const [store, collections, shopifyCosts, manualVariant, productOverrides, items, purchases] = await Promise.all([
      this.store(storeId),
      this.repository.collectionsByProduct(productIds),
      this.repository.shopifyCosts(variantIds),
      this.repository.manualVariantCosts(variantIds),
      this.repository.overridesFor(storeId, productIds, variantIds),
      this.repository.allItems(storeId),
      this.repository.receivedPurchases(storeId, variantIds),
    ]);
    const rule = { vatPercent: store.unitCostVatPercent == null ? null : Number(store.unitCostVatPercent), vatOnTop: store.unitCostVatOnTop ?? false };
    // VAT the business gets back is no part of what a product cost, and VAT it does not get back is.
    const cost = <T extends { amount: number }>(row: T): T => ({ ...row, amount: expenseCost(row.amount, rule, store.getsVatBack ?? null, UNIT) });
    const paid = <T extends { amount: number }>(row: T): T => ({ ...row, amount: billTotal(row.amount, rule, UNIT) });
    const overrides = [...productOverrides, ...manualVariant];
    const stockOrders = { purchases, currency: store.currencyCode, vatPercent: rule.vatPercent };
    const entered = new Map([...shopifyCosts, ...overrides].map((row) => [row.id, row.amount]));
    const paidOf = new Map([...shopifyCosts.map(paid), ...overrides.map(paid)].map((row) => [row.id, row.amount]));
    // The prices on a stock order are what the supplier is paid, VAT included.
    for (const row of purchaseCostRows({ ...stockOrders, withoutVat: false, overrides: overrides.map(paid), shopifyCosts: shopifyCosts.map(paid) })) {
      paidOf.set(row.id, row.amount);
      entered.set(row.id, rule.vatOnTop && rule.vatPercent ? Math.round((row.amount * UNIT * 100) / (100 + rule.vatPercent)) / UNIT : row.amount);
    }
    const counted = { overrides: overrides.map(cost), shopifyCosts: shopifyCosts.map(cost) };
    return {
      collections, ...counted, items: items as ItemRow[],
      purchaseCosts: purchaseCostRows({ ...stockOrders, withoutVat: store.getsVatBack === true, ...counted }),
      entered: (versionId: string | null) => (versionId === null ? null : (entered.get(versionId) ?? null)),
      paid: (versionId: string | null) => (versionId === null ? null : (paidOf.get(versionId) ?? null)),
    };
  }

  /** Resolves a batch of orders. The cost rows are loaded once for the whole batch. */
  async resolveBatch(
    storeId: string,
    storeCurrency: string,
    orders: Array<{ id: string; shopifyCreatedAt: Date; currencyCode: string | null; lineItems: Parameters<typeof toCostLine>[0][] }>,
  ): Promise<Array<{ orderId: string; costs: ResolvedOrderCosts }>> {
    const variantIds = [...new Set(orders.flatMap((o) => o.lineItems.flatMap((l) => (l.variantId ? [l.variantId] : []))))];
    const productIds = [...new Set(orders.flatMap((o) => o.lineItems.flatMap((l) => (l.productId ? [l.productId] : []))))];
    const inputs = await this.resolverInputs(storeId, variantIds, productIds);
    return orders.map((order) => ({
      orderId: order.id,
      costs: resolveOrderCosts({
        orderDate: order.shopifyCreatedAt,
        currency: order.currencyCode ?? storeCurrency,
        lines: order.lineItems.map((line) => toCostLine(line, inputs.collections)),
        shopifyCosts: inputs.shopifyCosts,
        overrides: inputs.overrides,
        purchaseCosts: inputs.purchaseCosts,
        items: inputs.items,
      }),
    }));
  }

  /**
   * What one unit of each variant costs today, from the same resolver as order COGS (AHM-200): the unit cost (the last stock
   * order that arrived, else a variant override, else a product override, else Shopify) plus the custom COGS items charged per unit. A cost that is
   * missing, in another currency, or has a per-unit custom cost that cannot be priced is Unknown, never 0. Items charged
   * per order or as a share of revenue are not part of what a unit in stock cost, so they are left out.
   */
  async unitCostsAt(storeId: string, variants: ReadonlyArray<{ variantId: string; productId: string }>, at: Date = this.now()): Promise<Map<string, UnitCost>> {
    const store = await this.store(storeId);
    const inputs = await this.resolverInputs(storeId, variants.map((v) => v.variantId), [...new Set(variants.map((v) => v.productId))]);
    return new Map<string, UnitCost>(
      variants.map((v): [string, UnitCost] => {
        const resolved = resolveOrderCosts({
          orderDate: at,
          currency: store.currencyCode,
          lines: [{ lineId: v.variantId, variantId: v.variantId, productId: v.productId, collectionIds: inputs.collections.get(v.productId) ?? [], quantity: 1, revenue: null }],
          shopifyCosts: inputs.shopifyCosts,
          overrides: inputs.overrides,
          purchaseCosts: inputs.purchaseCosts,
          items: inputs.items,
        });
        const line = resolved.lines[0]!;
        const perUnit = line.items.filter((i) => i.category === 'COGS' && i.basis === 'PER_UNIT');
        const customItems = perUnit.filter((i) => i.amount !== null).map((i) => ({ itemKey: i.itemKey, name: i.name, amount: i.amount! }));
        const custom = customItems.reduce((sum, i) => sum + i.amount, 0);
        const base = { currency: store.currencyCode, customItems, source: line.cogs.source, versionId: line.cogs.versionId, enteredCost: inputs.entered(line.cogs.versionId), paidCost: inputs.paid(line.cogs.versionId) };
        if (line.cogs.status !== 'KNOWN') return [v.variantId, { ...base, status: 'UNKNOWN' as const, unitCost: null, baseCost: null, customCost: custom, reason: line.cogs.reason ?? ('NO_COST' as const) }];
        if (perUnit.some((i) => i.amount === null)) return [v.variantId, { ...base, status: 'UNKNOWN' as const, unitCost: null, baseCost: line.cogs.unitCost, customCost: custom, reason: 'CUSTOM_COST_UNKNOWN' as const }];
        return [v.variantId, { ...base, status: 'KNOWN' as const, unitCost: line.cogs.unitCost! + custom, baseCost: line.cogs.unitCost, customCost: custom, reason: null }];
      }),
    );
  }

  // --- bulk cost as a share of price (AHM-313) --------------------------------------------------------------------

  private async variantCostRows(storeId: string, search: string | undefined) {
    const variants = await this.repository.variantsForCosts(storeId, search, MAX_VARIANTS_LISTED);
    const [costs, open] = await Promise.all([
      this.unitCostsAt(storeId, variants.map((v) => ({ variantId: v.variantId, productId: v.productId }))),
      this.repository.openVariantOverrides(storeId, variants.map((v) => v.variantId)),
    ]);
    return variants.map((v) => {
      const cost = costs.get(v.variantId)!;
      const override = open.get(v.variantId) ?? null;
      return {
        ...v,
        // As it was entered: the merchant edits this figure, and what it costs without or with VAT follows from it.
        unitCost: cost.unitCost === null || cost.enteredCost == null ? cost.unitCost : cost.enteredCost + cost.customCost,
        hasCost: cost.status === 'KNOWN',
        /** What it counts as in profit: without VAT the business gets back, with VAT it does not. */
        costInProfit: cost.unitCost,
        source: cost.source,
        /** A cost that was set as a share of the price, until the merchant edits it. */
        setAsPercentOfPrice: parseBulkNote(override?.note ?? null)?.percent ?? null,
        currentOverrideId: override?.id ?? null,
      };
    });
  }

  /** The cost list with its coverage. "Only missing" lists the variants with no known cost; the coverage counts every variant the search matches. */
  async listVariantCosts(storeId: string, query: { onlyMissing: boolean; search?: string; page: number; limit: number }) {
    const rows = await this.variantCostRows(storeId, query.search);
    const known = rows.filter((r) => r.hasCost).length;
    const shown = query.onlyMissing ? rows.filter((r) => !r.hasCost) : rows;
    const start = (query.page - 1) * query.limit;
    return {
      coverage: { known, total: rows.length, missing: rows.length - known },
      page: query.page,
      limit: query.limit,
      total: shown.length,
      truncated: rows.length >= MAX_VARIANTS_LISTED,
      variants: shown.slice(start, start + query.limit).map(({ currentOverrideId: _omit, ...row }) => row),
    };
  }

  /**
   * Sets the unit cost of many variants to a share of their price. A cost already known (Shopify or the merchant's) is
   * kept unless `replaceExisting` is set. Returns the batch id so the change can be undone.
   */
  async applyBulkPercent(storeId: string, userId: string | null, input: BulkPercentInput) {
    const store = await this.store(storeId);
    const all = await this.variantCostRows(storeId, input.filter?.search);
    let target = all;
    if (input.variantIds) {
      const wanted = new Set(input.variantIds);
      target = all.filter((r) => wanted.has(r.variantId));
      if (target.length !== wanted.size) throw new AppError('Some variants are not in this store', 404, 'COST_SCOPE_NOT_FOUND');
    } else if (input.filter?.onlyMissing) {
      target = all.filter((r) => !r.hasCost);
    }
    if (target.length > MAX_BULK) throw new AppError(`Change at most ${MAX_BULK} variants at a time; narrow the filter`, 400, 'COST_BULK_TOO_LARGE');
    const plan = planBulkPercent(
      target.map((r) => ({ variantId: r.variantId, productId: r.productId, price: r.price, hasCost: r.hasCost, currentOverrideId: r.currentOverrideId })),
      input.percent,
      input.replaceExisting,
    );
    const batchId = randomUUID();
    const result = await this.repository.applyBulk(storeId, batchId, input.percent, store.currencyCode, this.now(), userId, plan.apply);
    return {
      batchId,
      percent: input.percent,
      applied: result.applied,
      skipped: [...plan.skipped, ...result.conflicts.map((variantId) => ({ variantId, reason: 'CHANGED_JUST_NOW' as const }))],
      counts: {
        applied: result.applied,
        skippedNoPrice: plan.skipped.filter((s) => s.reason === 'NO_PRICE').length,
        skippedHasCost: plan.skipped.filter((s) => s.reason === 'HAS_COST').length,
        skippedChangedJustNow: result.conflicts.length,
      },
    };
  }

  /** Puts back what the batch replaced (the previous costs and their dates). Variants changed again since are left as they are and listed. */
  async undoBulkPercent(storeId: string, batchId: string) {
    const rows = await this.repository.bulkRows(storeId, batchId);
    if (rows.length === 0) throw new AppError('That bulk change was not found, or was already undone', 404, 'COST_BATCH_NOT_FOUND');
    const result = await this.repository.undoBulk(storeId, rows);
    return { batchId, restored: result.restored, changedSince: result.changedSince };
  }

  /** Every cost that applies to one order, line by line, with its source and the version used. */
  async orderCosts(storeId: string, orderId: string) {
    const store = await this.store(storeId);
    const order = await this.repository.orderWithLines(storeId, orderId);
    if (!order) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');
    const [resolved] = await this.resolveBatch(storeId, store.currencyCode, [order]);
    return { orderId, orderDate: order.shopifyCreatedAt, ...resolved!.costs };
  }

  /**
   * Product cost of whole orders, from the same resolver as the Money screen. An order whose cost is missing for any line is
   * Unknown (total null), never a partial sum. Orders that do not exist for the store are left out.
   */
  async orderCogsTotals(storeId: string, orderIds: string[]): Promise<Map<string, { total: number | null; currency: string }>> {
    const out = new Map<string, { total: number | null; currency: string }>();
    if (orderIds.length === 0) return out;
    const store = await this.store(storeId);
    for (let i = 0; i < orderIds.length; i += PAGE) {
      const orders = await this.repository.ordersWithLinesByIds(storeId, orderIds.slice(i, i + PAGE));
      for (const { orderId, costs } of await this.resolveBatch(storeId, store.currencyCode, orders)) {
        out.set(orderId, { total: costs.totals.cogs.status === 'KNOWN' ? costs.totals.cogs.total : null, currency: costs.currency });
      }
    }
    return out;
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
