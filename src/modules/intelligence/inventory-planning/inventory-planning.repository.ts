import { prisma } from '../../../lib/prisma.js';

const planningSelect = {
  inventoryRestockLeadTimeDays: true,
  inventoryLowStockThreshold: true,
  inventorySafetyBufferDays: true,
  inventoryDefaultSupplier: true,
  inventorySlowMovingDays: true,
} as const;

export type InventoryPlanningUpdate = {
  inventoryRestockLeadTimeDays: number;
  inventoryLowStockThreshold: number;
  /** Left out: unchanged. */
  inventorySafetyBufferDays?: number;
  /** Left out: unchanged. Null: no supplier. */
  inventoryDefaultSupplier?: string | null;
  /** Left out: unchanged. Stock with more days of cover than this is slow-moving (AHM-200). */
  inventorySlowMovingDays?: number;
};

export class InventoryPlanningRepository {
  findSettings(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: planningSelect });
  }

  storeExists(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { id: true } });
  }

  /** Saves the store defaults and keeps what they were and what they are now (AHM-198 history), in one transaction. */
  updateSettings(storeId: string, input: InventoryPlanningUpdate, changedByUserId: string | null = null) {
    return prisma.$transaction(async (tx) => {
      const before = await tx.store.findUnique({ where: { id: storeId }, select: planningSelect });
      const after = await tx.store.update({
        where: { id: storeId },
        data: {
          inventoryRestockLeadTimeDays: input.inventoryRestockLeadTimeDays,
          inventoryLowStockThreshold: input.inventoryLowStockThreshold,
          ...(input.inventorySafetyBufferDays !== undefined ? { inventorySafetyBufferDays: input.inventorySafetyBufferDays } : {}),
          ...(input.inventoryDefaultSupplier !== undefined ? { inventoryDefaultSupplier: input.inventoryDefaultSupplier } : {}),
          ...(input.inventorySlowMovingDays !== undefined ? { inventorySlowMovingDays: input.inventorySlowMovingDays } : {}),
          inventoryReviewedAt: new Date(),
        },
        select: planningSelect,
      });
      await tx.inventoryPlanningHistory.create({
        data: { storeId, scope: 'STORE', before: before ?? undefined, after, changedByUserId },
      });
      return after;
    });
  }
}

export const inventoryPlanningRepository = new InventoryPlanningRepository();
