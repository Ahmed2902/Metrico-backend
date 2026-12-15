import type { CostScopeType, Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import type { CostLine, ItemRow, OverrideRow, ShopifyCostRow } from './cost-resolver.js';
import { orderLineEconomicsRepository } from './order-line-economics.repository.js';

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

const orderLinesSelect = {
  id: true,
  shopifyCreatedAt: true,
  currencyCode: true,
  lineItems: {
    select: { id: true, variantId: true, productId: true, quantity: true, currentQuantity: true, discountedTotal: true, originalTotal: true },
  },
} as const;

export class CostRepository {
  storeCurrency(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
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

  orderWithLines(storeId: string, orderId: string) {
    return prisma.order.findFirst({ where: { id: orderId, storeId }, select: orderLinesSelect });
  }

  ordersWithLinesByIds(storeId: string, ids: string[]) {
    return prisma.order.findMany({ where: { storeId, id: { in: ids } }, select: orderLinesSelect });
  }

  async ordersWithLines(storeId: string, from: Date, to: Date, take: number, afterId?: string) {
    return prisma.order.findMany({
      where: { storeId, shopifyCreatedAt: { gte: from, lte: to }, isTest: { not: true }, cancelledAt: null },
      orderBy: { id: 'asc' },
      take,
      ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
      select: orderLinesSelect,
    });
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
      select: { id: true, variantId: true, amount: true, currency: true, effectiveFrom: true, effectiveUntil: true },
    });
    return rows.map((row) => ({
      id: row.id,
      scopeType: 'VARIANT' as const,
      scopeId: row.variantId,
      amount: num(row.amount),
      currencyCode: row.currency,
      effectiveFrom: row.effectiveFrom,
      effectiveUntil: row.effectiveUntil,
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

  async allItems(storeId: string): Promise<ItemRow[]> {
    return (await prisma.costItem.findMany({ where: { storeId } })).map(itemRow);
  }
}

export type OrderLineRow = Awaited<ReturnType<CostRepository['ordersWithLines']>>[number]['lineItems'][number];
export function toCostLine(row: OrderLineRow, collections: Map<string, string[]>): CostLine {
  const revenue = row.discountedTotal ?? row.originalTotal;
  return {
    lineId: row.id,
    variantId: row.variantId,
    productId: row.productId,
    collectionIds: row.productId ? (collections.get(row.productId) ?? []) : [],
    quantity: row.currentQuantity,
    revenue: revenue === null ? null : num(revenue),
  };
}
