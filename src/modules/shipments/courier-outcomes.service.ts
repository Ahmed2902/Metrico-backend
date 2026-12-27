import { countedOrderWhere, type OrderTrips } from '../../lib/closed-parcels.js';
import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { EGYPT_GOVERNORATES } from '../regions/index.js';
import { summariseCourierOutcomes, type OutcomeOrder } from './courier-outcomes.js';
import { deriveCourierRevenueEvidence, type VerifiedOutcome } from './courier-revenue.js';
import { CourierOutcomesRepository } from './courier-outcomes.repository.js';

const REGION_NAMES = new Map<string, string>(EGYPT_GOVERNORATES.flatMap((g) => [[g.code, g.name], [`EG-${g.code}`, g.name]] as Array<[string, string]>));

export interface OutcomeRange {
  from?: string;
  to?: string;
  days: number;
}

export class CourierOutcomesService {
  constructor(
    private readonly repository: Pick<CourierOutcomesRepository, 'storeInfo' | 'courierConnectedSince' | 'orders' | 'orderShipments' | 'unmatchedShipments'> = new CourierOutcomesRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Courier outcomes for orders created in the range. Only meaningful with a courier; the caller checks the mode. */
  async read(storeId: string, range: OutcomeRange) {
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    const from = range.from ?? addDateDays(today, -(range.days - 1));
    const to = range.to ?? today;
    const window = dateWindow(from, to, store.ianaTimezone);

    const [connectedSince, found, unmatched] = await Promise.all([
      this.repository.courierConnectedSince(storeId),
      this.repository.orders(storeId, window.instantFrom, window.instantTo),
      this.repository.unmatchedShipments(storeId, window.instantFrom, window.instantTo),
    ]);
    // An order from before the courier was connected never had a shipment to wait for; it is not "no shipment".
    const orders: OutcomeOrder[] = found.orders
      .filter((o) => o.shipments.length > 0 || (connectedSince !== null && o.orderCreatedAt >= connectedSince))
      .map((o) => ({ ...o, regionName: o.regionKey ? (REGION_NAMES.get(o.regionKey) ?? o.regionKey) : null }));

    return {
      range: { from, to, timezone: store.ianaTimezone },
      courierConnectedSince: connectedSince,
      truncated: found.truncated,
      unmatchedShipments: unmatched,
      ...summariseCourierOutcomes(orders),
    };
  }

  /**
   * The courier-verified outcome (and its day) of every order created in the range that has a shipment (AHM-274, AHM-273). An order with no
   * shipment is absent from `byOrder`. `connectedSince` is null when no courier is connected. `trips` picks the orders as the money
   * reads do.
   */
  async orderOutcomes(storeId: string, range: OutcomeRange, trips?: OrderTrips) {
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    const from = range.from ?? addDateDays(today, -(range.days - 1));
    const to = range.to ?? today;
    const window = dateWindow(from, to, store.ianaTimezone);
    const [connectedSince, shipments] = await Promise.all([
      this.repository.courierConnectedSince(storeId),
      this.repository.orderShipments(storeId, window.instantFrom, window.instantTo, countedOrderWhere(storeId, trips, store.ianaTimezone)),
    ]);
    const byOrder = new Map<string, { verified: VerifiedOutcome | null; eventAt: Date | null }>();
    for (const [orderId, legs] of shipments) {
      const evidence = deriveCourierRevenueEvidence(legs);
      byOrder.set(orderId, { verified: evidence.verifiedOutcome, eventAt: evidence.eventAt });
    }
    return { connectedSince, truncated: false, byOrder };
  }

  /** Since when a courier is connected, or null. */
  connectedSince(storeId: string) {
    return this.repository.courierConnectedSince(storeId);
  }
}

export const courierOutcomesService = new CourierOutcomesService();
