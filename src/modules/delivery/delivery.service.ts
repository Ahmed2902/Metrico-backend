import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { courierModeService, type CourierMode, type CourierModeService } from './courier-mode.js';
import { DeliveryRepository } from './delivery.repository.js';

export interface DeliveryRange {
  from?: string;
  to?: string;
  days: number;
}

/**
 * A metric is never a bare number that could be mistaken for zero.
 *  - AVAILABLE: `value` is real.
 *  - NEEDS_COURIER: it can only come from a courier and none is connected.
 *  - DATA_NOT_SYNCED: Metrico does not collect the input yet; says so instead of guessing.
 *  - COURIER_DATA_PENDING: a courier is connected but its outcomes are not yet turned into this metric.
 */
export type MetricValue =
  | { state: 'AVAILABLE'; value: number }
  | { state: 'NEEDS_COURIER'; message: 'Connect a courier to see this' }
  | { state: 'DATA_NOT_SYNCED'; message: string }
  | { state: 'COURIER_DATA_PENDING'; message: string };

const NEEDS_COURIER: MetricValue = { state: 'NEEDS_COURIER', message: 'Connect a courier to see this' };

export const COURIER_ONLY_METRICS = ['deliveryRate', 'refusalRate', 'returnToOriginRate', 'averageDeliveryDays'] as const;

/** Shopify's `displayFulfillmentStatus` values, grouped. Anything else is counted as `other`, never dropped. */
export function groupFulfilment(rows: Array<{ status: string | null; orders: number }>) {
  const out = { unfulfilled: 0, partiallyFulfilled: 0, fulfilled: 0, other: 0, unknown: 0 };
  for (const row of rows) {
    const status = row.status?.toUpperCase() ?? null;
    if (status === null) out.unknown += row.orders;
    else if (status === 'UNFULFILLED') out.unfulfilled += row.orders;
    else if (status === 'PARTIALLY_FULFILLED') out.partiallyFulfilled += row.orders;
    else if (status === 'FULFILLED') out.fulfilled += row.orders;
    else out.other += row.orders;
  }
  return out;
}

export function groupRefunds(rows: Array<{ status: string | null; orders: number }>) {
  let refunded = 0;
  let partiallyRefunded = 0;
  for (const row of rows) {
    const status = row.status?.toUpperCase();
    if (status === 'REFUNDED') refunded += row.orders;
    else if (status === 'PARTIALLY_REFUNDED') partiallyRefunded += row.orders;
  }
  return { refunded, partiallyRefunded };
}

export class DeliveryService {
  constructor(
    private readonly repository: DeliveryRepository = new DeliveryRepository(),
    private readonly mode: Pick<CourierModeService, 'get'> = courierModeService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** The Delivery view from Shopify alone, plus courier-only metrics that say what they need. */
  async overview(storeId: string, range: DeliveryRange) {
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const timezone = store.ianaTimezone;
    const today = storeDate(this.now(), timezone);
    const from = range.from ?? addDateDays(today, -(range.days - 1));
    const to = range.to ?? today;
    const window = dateWindow(from, to, timezone);

    const [mode, counts] = await Promise.all([
      this.mode.get(storeId),
      this.repository.shopifyOrderCounts(storeId, window.instantFrom, window.instantTo),
    ]);
    const fulfilment = groupFulfilment(counts.fulfilment);
    const { refunded, partiallyRefunded } = groupRefunds(counts.financial);
    const orders = counts.fulfilment.reduce((sum, r) => sum + r.orders, 0) + counts.cancelled;

    return {
      range: { from, to, timezone },
      courierMode: mode,
      shopify: {
        orders,
        ...fulfilment,
        cancelled: counts.cancelled,
        refunded,
        partiallyRefunded,
        // Shopify fulfilment timestamps are not synced yet, so this cannot be computed; it is never shown as 0.
        timeToFulfil: { state: 'DATA_NOT_SYNCED', message: 'Shopify fulfilment times are not collected yet' } satisfies MetricValue,
      },
      courier: this.courierMetrics(mode),
    };
  }

  private courierMetrics(mode: CourierMode): Record<(typeof COURIER_ONLY_METRICS)[number], MetricValue> {
    const value: MetricValue =
      mode === 'none'
        ? NEEDS_COURIER
        : { state: 'COURIER_DATA_PENDING', message: 'Bosta is connected; delivery outcomes are not yet counted for this metric' };
    return { deliveryRate: value, refusalRate: value, returnToOriginRate: value, averageDeliveryDays: value };
  }
}

export const deliveryService = new DeliveryService();
