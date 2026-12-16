import { AppError } from '../../errors/app-error.js';
import { PrismaRightNowStore, RIGHT_NOW_LIMIT, type RightNowStore } from './right-now.repository.js';
import { rightNowBoard } from './right-now.js';


/** Open shipments right now, by where they are (AHM-312). Read-only; the same read backs the MCP tool `metrico_get_delivery_right_now`. */
export class RightNowService {
  constructor(
    private readonly store: RightNowStore = new PrismaRightNowStore(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(storeId: string) {
    if (!(await this.store.storeInfo(storeId))) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const now = this.now();
    if (!(await this.store.courierConnected(storeId))) {
      // No courier: Shopify's own fulfilment status is all there is. It says nothing about delivery.
      return {
        courierConnected: false as const,
        checkedAt: now.toISOString(),
        basis: 'SHOPIFY_FULFILMENT' as const,
        note: 'Connect a courier to see where your parcels are. Until then this is Shopify fulfilment only, which says nothing about delivery.',
        shopify: await this.store.unfulfilledOrders(storeId),
      };
    }
    const shipments = await this.store.openShipments(storeId);
    return { courierConnected: true as const, checkedAt: now.toISOString(), basis: 'COURIER' as const, ...rightNowBoard(shipments, now), mayBeIncomplete: shipments.length >= RIGHT_NOW_LIMIT };
  }
}

export const rightNowService = new RightNowService();
