import { AppError } from '../../../errors/app-error.js';
import {
  inventoryPlanningRepository,
  type InventoryPlanningRepository,
} from './inventory-planning.repository.js';

export type InventoryPlanningSettings = {
  inventoryRestockLeadTimeDays: number;
  inventoryLowStockThreshold: number;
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
    input: InventoryPlanningSettings,
  ): Promise<InventoryPlanningSettings> {
    const existing = await this.repository.storeExists(storeId);
    if (!existing) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return this.repository.updateSettings(storeId, input);
  }
}

export const inventoryPlanningService = new InventoryPlanningService();
