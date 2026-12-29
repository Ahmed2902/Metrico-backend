import type { CostScopeType, Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import type { LineRule } from '../feature-flags/index.js';
import { lineTaxSelect, orderTaxSelect } from '../shopify/index.js';
import { readWithNetTotals } from './net-totals.repository.js';
import type { CostLine, ItemRow, OverrideRow, ShopifyCostRow } from './cost-resolver.js';
import { orderLineEconomicsRepository } from './order-line-economics.repository.js';
import type { ReceivedPurchase } from './purchase-cost.js';
import { BULK_NOTE_PREFIX, bulkNote, parseBulkNote } from './bulk-cost.js';

const num = (value: { toString(): string }) => Number(value.toString());

export type ItemVersionRow = ItemRow & { notes: string | null; createdAt: Date; createdByUserId: string | null };
const itemRow = (row: Prisma.CostItemGetPayload<object>): ItemVersionRow => ({
  id: row.id,
  itemKey: row.itemKey,
  version: row.version,
  name: row.name,
  category: row.category,
  basis: row.basis,
  amount: num(row.amount),
  currencyCode: row.currencyCode,
  scopeType: row.scopeType,
  scopeId: row.scopeId,
  effectiveFrom: row.effectiveFrom,
  effectiveUntil: row.effectiveUntil,
  notes: row.notes,
  createdAt: row.createdAt,
  createdByUserId: row.createdByUserId,
});

export type OverrideDetail = OverrideRow & { note: string | null; createdAt: Date; createdByUserId: string | null };
const overrideRow = (row: Prisma.CogsOverrideGetPayload<object>): OverrideDetail => ({
  id: row.id,
  scopeType: row.scopeType,
  scopeId: row.scopeId,
  amount: num(row.amount),
  currencyCode: row.currencyCode,
  effectiveFrom: row.effectiveFrom,
  effectiveUntil: row.effectiveUntil,
  note: row.note,
  createdAt: row.createdAt,
  createdByUserId: row.createdByUserId,
});

const REFUND_AMOUNTS = { select: { quantity: true, subtotal: true, tax: true } } as const;
const orderLinesSelect = (rule: LineRule) => ({
  id: true,
  shopifyCreatedAt: true,
  currencyCode: true,
  ...orderTaxSelect(rule),
  lineItems: {
    select: {
      id: true, variantId: true, productId: true, quantity: true, currentQuantity: true, discountedTotal: true, originalTotal: true, totalDiscount: true, discountAllocations: true,
      ...lineTaxSelect(rule),
      // Only the tax rule reads the refunds here. Typed as always there, so these rows and those of the returns read are one kind.
      refundLines: (rule.withoutTax ? REFUND_AMOUNTS : false) as typeof REFUND_AMOUNTS,
    },
  },
}) as const;

export class CostRepository {
  storeCurrency(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true, getsVatBack: true, unitCostVatPercent: true, unitCostVatOnTop: true } });
  }

  /** Says what VAT is in unit costs, or whether the business gets VAT back. Every product cost can change by it, so all orders are worked out again. */
  async setCostVat(storeId: string, data: { getsVatBack?: boolean | null; unitCostVatPercent?: number | null; unitCostVatOnTop?: boolean }) {
    await prisma.$transaction(async (tx) => {
      const store = await tx.store.update({ where: { id: storeId }, data, select: { unitCostVatPercent: true } });
      if ('unitCostVatPercent' in data || Number(store.unitCostVatPercent ?? 0) > 0) await orderLineEconomicsRepository.touchCosts(storeId, new Date(), new Date(0), tx);
    });
  }

  async scopeExists(storeId: string, scopeType: CostScopeType | 'PRODUCT' | 'VARIANT', scopeId: string): Promise<boolean> {
    if (scopeType === 'PRODUCT') return (await prisma.product.count({ where: { id: scopeId, storeId, deletedAt: null } })) > 0;
    if (scopeType === 'VARIANT') return (await prisma.productVariant.count({ where: { id: scopeId, storeId, deletedAt: null } })) > 0;
    if (scopeType === 'COLLECTION') return (await prisma.collection.count({ where: { id: scopeId, storeId, deletedAt: null } })) > 0;
    return true;
  }

  // --- COGS overrides ---------------------------------------------------------------------------------------------

  async listOverrides(storeId: string, filter: { scopeType?: 'PRODUCT' | 'VARIANT'; scopeId?: string }) {
    const rows = await prisma.cogsOverride.findMany({
      where: { storeId, ...(filter.scopeType ? { scopeType: filter.scopeType } : {}), ...(filter.scopeId ? { scopeId: filter.scopeId } : {}) },
      orderBy: [{ scopeId: 'asc' }, { effectiveFrom: 'desc' }],
    });
    return rows.map(overrideRow);
  }

  async latestOverride(storeId: string, scopeType: 'PRODUCT' | 'VARIANT', scopeId: string) {
    const row = await prisma.cogsOverride.findFirst({ where: { storeId, scopeType, scopeId }, orderBy: { effectiveFrom: 'desc' } });
    return row ? overrideRow(row) : null;
  }

  findOverride(storeId: string, id: string) {
    return prisma.cogsOverride.findFirst({ where: { id, storeId } }).then((row) => (row ? overrideRow(row) : null));
  }

  /** Ends the current version at the new start and adds the next one, together. */
  async appendOverride(
    storeId: string,
    data: { scopeType: 'PRODUCT' | 'VARIANT'; scopeId: string; amount: number; currencyCode: string; effectiveFrom: Date; note?: string; createdByUserId: string | null },
    closeId: string | null,
  ) {
    return prisma.$transaction(async (tx) => {
      if (closeId) await tx.cogsOverride.update({ where: { id: closeId }, data: { effectiveUntil: data.effectiveFrom } });
      const row = overrideRow(await tx.cogsOverride.create({ data: { storeId, ...data } }));
      await orderLineEconomicsRepository.touchCosts(storeId, new Date(), data.effectiveFrom, tx);
      return row;
    });
  }

  async endOverride(id: string, effectiveUntil: Date) {
    return prisma.$transaction(async (tx) => {
      const row = await tx.cogsOverride.update({ where: { id }, data: { effectiveUntil } });
      await orderLineEconomicsRepository.touchCosts(row.storeId, new Date(), effectiveUntil, tx);
      return overrideRow(row);
    });
  }

  // --- custom items -----------------------------------------------------------------------------------------------

  /** Latest version of every item, newest first. */
  async listItemHeads(storeId: string) {
    const rows = await prisma.costItem.findMany({ where: { storeId }, orderBy: [{ itemKey: 'asc' }, { version: 'desc' }], distinct: ['itemKey'] });
    return rows.map(itemRow).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async itemHistory(storeId: string, itemKey: string) {
    const rows = await prisma.costItem.findMany({ where: { storeId, itemKey }, orderBy: { version: 'asc' } });
    return rows.map(itemRow);
  }

  /** Every version of items of this name and scope, whatever their itemKey, to check for overlap. */
  async sameNameAndScope(storeId: string, name: string, scopeType: CostScopeType, scopeId: string | null) {
    const rows = await prisma.costItem.findMany({ where: { storeId, name: { equals: name, mode: 'insensitive' }, scopeType, scopeId } });
    return rows.map(itemRow);
  }

  async createItem(storeId: string, data: Omit<Prisma.CostItemUncheckedCreateInput, 'storeId' | 'itemKey' | 'version'>) {
    return prisma.$transaction(async (tx) => {
      const row = itemRow(await tx.costItem.create({ data: { ...data, storeId, itemKey: crypto.randomUUID(), version: 1 } }));
      await orderLineEconomicsRepository.touchCosts(storeId, new Date(), data.effectiveFrom as Date, tx);
      return row;
    });
  }

  async appendItemVersion(storeId: string, head: ItemVersionRow, data: Omit<Prisma.CostItemUncheckedCreateInput, 'storeId' | 'itemKey' | 'version'>, closeAt: Date | null) {
    return prisma.$transaction(async (tx) => {
      if (closeAt) await tx.costItem.update({ where: { id: head.id }, data: { effectiveUntil: closeAt } });
      const row = itemRow(await tx.costItem.create({ data: { ...data, storeId, itemKey: head.itemKey, version: head.version + 1 } }));
      await orderLineEconomicsRepository.touchCosts(storeId, new Date(), data.effectiveFrom as Date, tx);
      return row;
    });
  }

  async endItem(id: string, effectiveUntil: Date) {
    return prisma.$transaction(async (tx) => {
      const row = await tx.costItem.update({ where: { id }, data: { effectiveUntil } });
      await orderLineEconomicsRepository.touchCosts(row.storeId, new Date(), effectiveUntil, tx);
      return itemRow(row);
    });
  }

  // --- resolver inputs --------------------------------------------------------------------------------------------

  async orderWithLines(storeId: string, orderId: string) {
    return (await readWithNetTotals(storeId, (rule) => prisma.order.findMany({ where: { id: orderId, storeId }, select: orderLinesSelect(rule), take: 1 })))[0] ?? null;
  }

  ordersWithLinesByIds(storeId: string, ids: string[]) {
    return readWithNetTotals(storeId, (rule) => prisma.order.findMany({ where: { storeId, id: { in: ids } }, select: orderLinesSelect(rule) }));
  }

  async ordersWithLines(storeId: string, from: Date, to: Date, take: number, afterId?: string) {
    return readWithNetTotals(storeId, (rule) => prisma.order.findMany({
      where: { storeId, shopifyCreatedAt: { gte: from, lte: to }, isTest: { not: true }, cancelledAt: null },
      orderBy: { id: 'asc' },
      take,
      ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
      select: orderLinesSelect(rule),
    }));
  }

  async collectionsByProduct(productIds: string[]): Promise<Map<string, string[]>> {
    if (productIds.length === 0) return new Map();
    const rows = await prisma.productCollection.findMany({ where: { productId: { in: productIds } }, select: { productId: true, collectionId: true } });
    const out = new Map<string, string[]>();
    for (const row of rows) out.set(row.productId, [...(out.get(row.productId) ?? []), row.collectionId]);
    return out;
  }

  async shopifyCosts(variantIds: string[]): Promise<ShopifyCostRow[]> {
    if (variantIds.length === 0) return [];
    const rows = await prisma.variantCost.findMany({
      where: { variantId: { in: variantIds }, source: 'SHOPIFY' },
      select: { id: true, variantId: true, amount: true, currency: true, effectiveFrom: true, effectiveUntil: true },
    });
    return rows.map((row) => ({ ...row, amount: num(row.amount) }));
  }

  /** Manual and imported rows in the variant cost history count as variant overrides, for stores that kept one there. */
  async manualVariantCosts(variantIds: string[]): Promise<OverrideRow[]> {
    if (variantIds.length === 0) return [];
    const rows = await prisma.variantCost.findMany({
      where: { variantId: { in: variantIds }, source: { in: ['MANUAL', 'IMPORTED'] } },
      select: { id: true, variantId: true, amount: true, currency: true, effectiveFrom: true, effectiveUntil: true, createdAt: true },
    });
    return rows.map((row) => ({
      id: row.id,
      scopeType: 'VARIANT' as const,
      scopeId: row.variantId,
      amount: num(row.amount),
      currencyCode: row.currency,
      effectiveFrom: row.effectiveFrom,
      effectiveUntil: row.effectiveUntil,
      createdAt: row.createdAt,
    }));
  }

  /** Stock orders that arrived with any of these variants, with all their lines: freight and customs are shared over the whole order. */
  async receivedPurchases(storeId: string, variantIds: string[]): Promise<ReceivedPurchase[]> {
    if (variantIds.length === 0) return [];
    const rows = await prisma.stockPurchase.findMany({
      where: { storeId, status: 'RECEIVED', costsFrom: { not: null }, lines: { some: { variantId: { in: variantIds } } } },
      select: {
        id: true, currencyCode: true, costsFrom: true, costsRecordedAt: true, vatAmount: true, freightAmount: true, customsAmount: true,
        lines: { select: { id: true, variantId: true, units: true, unitCost: true, stockBefore: true, variant: { select: { productId: true } } }, orderBy: [{ position: 'asc' }, { id: 'asc' }] },
      },
    });
    const numOrNull = (value: { toString(): string } | null) => (value === null ? null : num(value));
    return rows.map((row) => ({
      id: row.id, currencyCode: row.currencyCode, costsFrom: row.costsFrom!, recordedAt: row.costsRecordedAt ?? row.costsFrom!,
      vatAmount: numOrNull(row.vatAmount), freightAmount: numOrNull(row.freightAmount), customsAmount: numOrNull(row.customsAmount),
      lines: row.lines.map((l) => ({ id: l.id, variantId: l.variantId, productId: l.variant?.productId ?? null, units: l.units, unitCost: numOrNull(l.unitCost), stockBefore: l.stockBefore })),
    }));
  }

  async overridesFor(storeId: string, productIds: string[], variantIds: string[]): Promise<OverrideRow[]> {
    const rows = await prisma.cogsOverride.findMany({
      where: {
        storeId,
        OR: [
          { scopeType: 'PRODUCT', scopeId: { in: productIds } },
          { scopeType: 'VARIANT', scopeId: { in: variantIds } },
        ],
      },
    });
    return rows.map(overrideRow);
  }

  // --- bulk cost as a share of price (AHM-313) --------------------------------------------------------------------

  /** Live variants of the store, with the product title, for the cost list and the bulk change. */
  async variantsForCosts(storeId: string, search: string | undefined, take: number) {
    const term = search?.trim();
    const rows = await prisma.productVariant.findMany({
      where: {
        storeId,
        deletedAt: null,
        product: { deletedAt: null },
        ...(term
          ? { OR: [{ title: { contains: term, mode: 'insensitive' } }, { sku: { contains: term, mode: 'insensitive' } }, { product: { title: { contains: term, mode: 'insensitive' } } }] }
          : {}),
      },
      orderBy: [{ product: { title: 'asc' } }, { position: 'asc' }, { id: 'asc' }],
      take,
      select: { id: true, productId: true, title: true, sku: true, price: true, product: { select: { title: true } } },
    });
    return rows.map((row) => ({
      variantId: row.id,
      productId: row.productId,
      productTitle: row.product.title,
      variantTitle: row.title,
      sku: row.sku,
      price: row.price === null ? null : num(row.price),
    }));
  }

  /** The open variant-level override of each variant, if any. */
  async openVariantOverrides(storeId: string, variantIds: string[]): Promise<Map<string, { id: string; note: string | null }>> {
    if (variantIds.length === 0) return new Map();
    const rows = await prisma.cogsOverride.findMany({
      where: { storeId, scopeType: 'VARIANT', scopeId: { in: variantIds }, effectiveUntil: null },
      select: { id: true, scopeId: true, note: true },
    });
    return new Map(rows.map((row) => [row.scopeId, { id: row.id, note: row.note }]));
  }

  /** Adds the batch's overrides together. A variant whose open override started at or after `at` is skipped, never overwritten. */
  async applyBulk(
    storeId: string,
    batchId: string,
    percent: number,
    currencyCode: string,
    at: Date,
    userId: string | null,
    rows: Array<{ variantId: string; amount: number }>,
  ): Promise<{ applied: number; conflicts: string[] }> {
    return prisma.$transaction(async (tx) => {
      let applied = 0;
      const conflicts: string[] = [];
      for (const row of rows) {
        const latest = await tx.cogsOverride.findFirst({ where: { storeId, scopeType: 'VARIANT', scopeId: row.variantId }, orderBy: { effectiveFrom: 'desc' } });
        if (latest && latest.effectiveFrom.getTime() >= at.getTime()) {
          conflicts.push(row.variantId);
          continue;
        }
        const close = latest && (latest.effectiveUntil === null || latest.effectiveUntil.getTime() > at.getTime()) ? latest.id : null;
        if (close) await tx.cogsOverride.update({ where: { id: close }, data: { effectiveUntil: at } });
        await tx.cogsOverride.create({
          data: { storeId, scopeType: 'VARIANT', scopeId: row.variantId, amount: row.amount, currencyCode, effectiveFrom: at, note: bulkNote(batchId, percent, close), createdByUserId: userId },
        });
        applied += 1;
      }
      if (applied > 0) await orderLineEconomicsRepository.touchCosts(storeId, new Date(), at, tx);
      return { applied, conflicts };
    }, { timeout: 60_000 });
  }

  async bulkRows(storeId: string, batchId: string) {
    const rows = await prisma.cogsOverride.findMany({ where: { storeId, note: { startsWith: `${BULK_NOTE_PREFIX}${batchId};` } } });
    return rows.map(overrideRow);
  }

  /** Puts back what the batch replaced. A row that was changed again after the batch is left alone and reported. */
  async undoBulk(storeId: string, rows: OverrideDetail[]): Promise<{ restored: number; changedSince: string[] }> {
    return prisma.$transaction(async (tx) => {
      let restored = 0;
      const changedSince: string[] = [];
      let earliest: Date | null = null;
      for (const row of rows) {
        const newer = await tx.cogsOverride.count({ where: { storeId, scopeType: 'VARIANT', scopeId: row.scopeId, effectiveFrom: { gt: row.effectiveFrom } } });
        const current = await tx.cogsOverride.findUnique({ where: { id: row.id }, select: { effectiveUntil: true } });
        if (newer > 0 || !current || current.effectiveUntil !== null) {
          changedSince.push(row.scopeId);
          continue;
        }
        const parsed = parseBulkNote(row.note);
        await tx.cogsOverride.delete({ where: { id: row.id } });
        if (parsed?.closedOverrideId) await tx.cogsOverride.update({ where: { id: parsed.closedOverrideId }, data: { effectiveUntil: null } });
        restored += 1;
        if (!earliest || row.effectiveFrom < earliest) earliest = row.effectiveFrom;
      }
      if (restored > 0 && earliest) await orderLineEconomicsRepository.touchCosts(storeId, new Date(), earliest, tx);
      return { restored, changedSince };
    }, { timeout: 60_000 });
  }

  async allItems(storeId: string): Promise<ItemRow[]> {
    return (await prisma.costItem.findMany({ where: { storeId } })).map(itemRow);
  }
}

export type OrderLineRow = Awaited<ReturnType<CostRepository['ordersWithLines']>>[number]['lineItems'][number];
export function toCostLine(row: OrderLineRow, collections: Map<string, string[]>): CostLine {
  // An unreadable line has no revenue to take a percentage of: the cost is Unknown (NO_REVENUE), never a share of the full price.
  const revenue = row.discountNet ? row.netTotal : (row.discountedTotal ?? row.originalTotal);
  return {
    lineId: row.id,
    variantId: row.variantId,
    productId: row.productId,
    collectionIds: row.productId ? (collections.get(row.productId) ?? []) : [],
    quantity: row.currentQuantity,
    revenue: revenue === null ? null : num(revenue),
  };
}
