import { AppError } from '../../errors/app-error.js';
import { COURIER_HEALTH_THRESHOLDS, courierHealthItems } from './courier-health.js';
import { CourierHealthRepository, HEALTH_ROW_LIMIT } from './courier-health.repository.js';

const DAY = 86_400_000;

/**
 * Courier data-quality items, read from what is stored (AHM-212). A store with no courier connection has none: without a
 * courier there is nothing to drift from, and Delivery says so in its own mode. The same read feeds the daily findings run.
 */
export class CourierHealthService {
  constructor(
    private readonly repository: Pick<CourierHealthRepository, 'storeInfo' | 'courierConnectedSince' | 'fulfilledOrdersWithoutShipment' | 'candidateShipments'> = new CourierHealthRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(storeId: string) {
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const now = this.now();
    const since = await this.repository.courierConnectedSince(storeId);
    if (!since) return { checkedAt: now.toISOString(), courierConnected: false as const, thresholds: COURIER_HEALTH_THRESHOLDS, items: [], note: 'No courier is connected, so there is nothing to compare Shopify with.' };
    const [orders, shipments] = await Promise.all([
      this.repository.fulfilledOrdersWithoutShipment(storeId, since, new Date(now.getTime() - COURIER_HEALTH_THRESHOLDS.noShipmentDays * DAY)),
      this.repository.candidateShipments(storeId, now),
    ]);
    const items = courierHealthItems({ now, orders, shipments });
    return {
      checkedAt: now.toISOString(),
      courierConnected: true as const,
      thresholds: COURIER_HEALTH_THRESHOLDS,
      coverage: {
        note: 'Orders are checked from the day the courier was connected. Each check reads up to ' + HEALTH_ROW_LIMIT + ' of the newest rows.',
        ordersFrom: since.toISOString(),
        ordersChecked: orders.length,
        shipmentsChecked: shipments.length,
        mayBeIncomplete: orders.length >= HEALTH_ROW_LIMIT || shipments.length >= HEALTH_ROW_LIMIT,
      },
      items,
    };
  }
}

export const courierHealthService = new CourierHealthService();
