import { AppError } from '../../errors/app-error.js';
import { costService, type CostService } from '../costs/index.js';
import { lostAndStuck } from './lost-stuck.js';
import { LostStuckRepository } from './lost-stuck.repository.js';
import { HEALTH_ROW_LIMIT } from './courier-health.repository.js';

/** Lost and stuck parcels with the money in them (AHM-293). Read-only: Metrico never files a courier claim itself. */
export class LostStuckService {
  constructor(
    private readonly repository: Pick<LostStuckRepository, 'courierConnected' | 'storeInfo' | 'candidates'> = new LostStuckRepository(),
    private readonly costs: Pick<CostService, 'orderCogsTotals'> = costService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(storeId: string, page = 1, limit = 50) {
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const now = this.now();
    if (!(await this.repository.courierConnected(storeId))) {
      return { courierConnected: false as const, checkedAt: now.toISOString(), note: 'Connect a courier to see lost and stuck parcels.', items: [], total: 0, page, hasMore: false };
    }
    const candidates = await this.repository.candidates(storeId, now);
    const orderIds = [...new Set(candidates.flatMap((c) => (c.orderId ? [c.orderId] : [])))];
    const costs = await this.costs.orderCogsTotals(storeId, orderIds);
    const { rows, totals } = lostAndStuck(candidates, costs, now);
    const start = (page - 1) * limit;
    return {
      courierConnected: true as const,
      checkedAt: now.toISOString(),
      label: 'Read from the courier’s own status text. Check with the courier before you make a claim.',
      totals,
      coverage: { mayBeIncomplete: candidates.length >= HEALTH_ROW_LIMIT },
      items: rows.slice(start, start + limit),
      total: rows.length,
      page,
      hasMore: start + limit < rows.length,
    };
  }
}

export const lostStuckService = new LostStuckService();
