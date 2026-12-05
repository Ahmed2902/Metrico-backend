import { prisma } from '../../../lib/prisma.js';

const planningSelect = {
  inventoryRestockLeadTimeDays: true,
  inventoryLowStockThreshold: true,
} as const;

export class InventoryPlanningRepository {
  findSettings(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: planningSelect });
  }

  storeExists(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { id: true } });
  }

  updateSettings(
    storeId: string,
    input: { inventoryRestockLeadTimeDays: number; inventoryLowStockThreshold: number },
  ) {
    return prisma.store.update({
      where: { id: storeId },
      data: {
        inventoryRestockLeadTimeDays: input.inventoryRestockLeadTimeDays,
        inventoryLowStockThreshold: input.inventoryLowStockThreshold,
        inventoryReviewedAt: new Date(),
      },
      select: planningSelect,
    });
  }
}

export const inventoryPlanningRepository = new InventoryPlanningRepository();
