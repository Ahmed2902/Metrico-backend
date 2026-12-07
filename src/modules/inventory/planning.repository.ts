import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { applyPatch, isEmptyOverride, sameOverride, type OverrideInput, type OverrideValues } from './planning.model.js';

export interface OverrideRow extends OverrideValues {
  id: string;
  productId: string | null;
  variantId: string | null;
  productTitle: string;
  variantTitle: string | null;
  updatedAt: Date;
}

type Target = { productId: string; variantId?: undefined } | { variantId: string; productId?: undefined };
const valuesOf = (r: OverrideValues | null): OverrideValues | null => (r ? { leadTimeDays: r.leadTimeDays, safetyBufferDays: r.safetyBufferDays, supplierName: r.supplierName } : null);

/** Planning overrides per product or variant, with history. Store defaults live on Store and are written by the intelligence settings route. */
export class PlanningRepository {
  storeDefaults(storeId: string) {
    return prisma.store.findUnique({
      where: { id: storeId },
      select: { inventoryRestockLeadTimeDays: true, inventorySafetyBufferDays: true, inventoryDefaultSupplier: true, inventoryLowStockThreshold: true, inventorySlowMovingDays: true, inventoryReviewedAt: true },
    });
  }

  /** The product (and variant) in this store, with titles. Null when it is not this store's. */
  async target(storeId: string, target: Target) {
    if (target.variantId) {
      const v = await prisma.productVariant.findFirst({ where: { id: target.variantId, storeId, deletedAt: null }, select: { id: true, productId: true, title: true, product: { select: { title: true } } } });
      return v ? { productId: v.productId, variantId: v.id, productTitle: v.product.title, variantTitle: v.title } : null;
    }
    const p = await prisma.product.findFirst({ where: { id: target.productId, storeId, deletedAt: null }, select: { id: true, title: true } });
    return p ? { productId: p.id, variantId: null, productTitle: p.title, variantTitle: null } : null;
  }

  async overrides(storeId: string): Promise<OverrideRow[]> {
    const rows = await prisma.inventoryPlanningOverride.findMany({
      where: { storeId },
      select: {
        id: true, productId: true, variantId: true, leadTimeDays: true, safetyBufferDays: true, supplierName: true, updatedAt: true,
        product: { select: { title: true } },
        variant: { select: { title: true, product: { select: { title: true } } } },
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    });
    return rows.map((r) => ({
      id: r.id, productId: r.productId, variantId: r.variantId,
      leadTimeDays: r.leadTimeDays, safetyBufferDays: r.safetyBufferDays, supplierName: r.supplierName,
      productTitle: r.product?.title ?? r.variant?.product.title ?? '',
      variantTitle: r.variant?.title ?? null,
      updatedAt: r.updatedAt,
    }));
  }

  /** Overrides for these products and variants (the rows the forecast needs). */
  overridesFor(storeId: string, productIds: string[], variantIds: string[]) {
    return prisma.inventoryPlanningOverride.findMany({
      where: { storeId, OR: [{ productId: { in: productIds } }, { variantId: { in: variantIds } }] },
      select: { productId: true, variantId: true, leadTimeDays: true, safetyBufferDays: true, supplierName: true },
    });
  }

  /** Applies a partial change, deletes the row when nothing is left to override, and keeps the before and after. */
  async save(storeId: string, userId: string | null, target: Target, patch: Pick<OverrideInput, 'leadTimeDays' | 'safetyBufferDays' | 'supplierName'>) {
    return prisma.$transaction(async (tx) => {
      const where = target.variantId ? { storeId, variantId: target.variantId } : { storeId, productId: target.productId };
      const current = await tx.inventoryPlanningOverride.findFirst({ where });
      const before = valuesOf(current);
      const after = applyPatch(before, patch);
      if (sameOverride(before, after)) return { id: current?.id ?? null, values: isEmptyOverride(after) ? null : after, changed: false };

      let id: string | null = null;
      if (isEmptyOverride(after)) {
        if (current) await tx.inventoryPlanningOverride.delete({ where: { id: current.id } });
      } else if (current) {
        id = current.id;
        await tx.inventoryPlanningOverride.update({ where: { id: current.id }, data: { ...after, updatedByUserId: userId } });
      } else {
        const created = await tx.inventoryPlanningOverride.create({ data: { storeId, ...target, ...after, updatedByUserId: userId }, select: { id: true } });
        id = created.id;
      }
      await tx.inventoryPlanningHistory.create({
        data: {
          storeId,
          scope: target.variantId ? 'VARIANT' : 'PRODUCT',
          productId: target.productId ?? null,
          variantId: target.variantId ?? null,
          before: before ?? Prisma.DbNull,
          after: isEmptyOverride(after) ? Prisma.DbNull : after,
          changedByUserId: userId,
        },
      });
      return { id, values: isEmptyOverride(after) ? null : after, changed: true };
    });
  }

  /** Removes one override by id. Returns false when it is not this store's. */
  async remove(storeId: string, userId: string | null, overrideId: string) {
    return prisma.$transaction(async (tx) => {
      const current = await tx.inventoryPlanningOverride.findFirst({ where: { id: overrideId, storeId } });
      if (!current) return false;
      await tx.inventoryPlanningOverride.delete({ where: { id: current.id } });
      await tx.inventoryPlanningHistory.create({
        data: { storeId, scope: current.variantId ? 'VARIANT' : 'PRODUCT', productId: current.productId, variantId: current.variantId, before: valuesOf(current)!, after: Prisma.DbNull, changedByUserId: userId },
      });
      return true;
    });
  }

  async history(storeId: string, limit: number, page: number) {
    const [total, rows] = await Promise.all([
      prisma.inventoryPlanningHistory.count({ where: { storeId } }),
      prisma.inventoryPlanningHistory.findMany({
        where: { storeId },
        orderBy: [{ changedAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: { id: true, scope: true, productId: true, variantId: true, before: true, after: true, changedByUserId: true, changedAt: true },
      }),
    ]);
    return { total, rows };
  }
}
