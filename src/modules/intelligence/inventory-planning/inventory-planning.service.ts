import { AppError } from '../../../errors/app-error.js';
import {
  inventoryPlanningRepository,
  type InventoryPlanningRepository,
  type InventoryPlanningUpdate,
} from './inventory-planning.repository.js';

export type InventoryPlanningSettings = {
  inventoryRestockLeadTimeDays: number;
  inventoryLowStockThreshold: number;
  inventorySafetyBufferDays: number;
  inventoryDefaultSupplier: string | null;
  inventorySlowMovingDays: number;
};

export class InventoryPlanningService {
  constructor(
    private readonly repository: InventoryPlanningRepository = inventoryPlanningRepository,
  ) {}

  async get(storeId: string): Promise<InventoryPlanningSettings> {
    const settings = await this.repository.findSettings(storeId);
    if (!settings) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return settings;
  }

  async update(
    storeId: string,
    input: InventoryPlanningUpdate,
    changedByUserId: string | null = null,
  ): Promise<InventoryPlanningSettings> {
    const existing = await this.repository.storeExists(storeId);
    if (!existing) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return this.repository.updateSettings(storeId, input, changedByUserId);
  }
}

export const inventoryPlanningService = new InventoryPlanningService();
