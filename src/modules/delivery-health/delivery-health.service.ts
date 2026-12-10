import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { providerLabel } from '../ads/index.js';
import {
  DELIVERY_HEALTH_CONTRACT_VERSION,
  DELIVERY_HEALTH_NOTES,
  DELIVERY_PROVIDERS,
  LATE_AFTER_HOURS,
  providerHealth,
  type DeliveryCell,
  type DeliveryProvider,
  type PurchaseGap,
} from './delivery-health.model.js';
import { DeliveryHealthRepository } from './delivery-health.repository.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const deliveryHealthQuerySchema = z
  .object({
    from: date.optional(),
    to: date.optional(),
    days: z.coerce.number().int().min(1).max(90).default(7),
    compare: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
    provider: z.enum(['ALL', 'META', 'TIKTOK', 'GOOGLE_ADS']).default('ALL'),
  })
  .refine((v) => Boolean(v.from) === Boolean(v.to), { message: 'from and to must be provided together' });
export type DeliveryHealthQuery = z.input<typeof deliveryHealthQuerySchema>;

export type PreviousPurchases = { provider: DeliveryProvider; purchases: DeliveryCell; purchaseGap: PurchaseGap };

function datesBetween(from: string, to: string) {
  const days: string[] = [];
  for (let d = from; d <= to; d = addDateDays(d, 1)) days.push(d);
  return days;
}

export class DeliveryHealthService {
  constructor(
    private readonly repository: Pick<DeliveryHealthRepository, 'storeSettings' | 'deliveryRows' | 'orderGap' | 'destinations'> & { orderGapDaily?: DeliveryHealthRepository['orderGapDaily'] } = new DeliveryHealthRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Delivery health for a period. With `compare`, the period right before it of the same length is read too, so findings
   * and screens can say "down from". The store's own timezone decides which day an event belongs to.
   */
  async read(storeId: string, rawQuery: DeliveryHealthQuery) {
    const query = deliveryHealthQuerySchema.parse(rawQuery);
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const now = this.now();
    const today = storeDate(now, store.ianaTimezone);
    const to = query.to ?? today;
    const from = query.from ?? addDateDays(to, -(query.days - 1));
    if (from > to) throw new AppError('from must be on or before to', 400, 'DELIVERY_HEALTH_BAD_RANGE');
    const days = datesBetween(from, to);
    if (days.length > 90) throw new AppError('The range can be at most 90 days', 400, 'DELIVERY_HEALTH_BAD_RANGE');

    const read = async (rangeFrom: string, rangeTo: string) => {
      const window = dateWindow(rangeFrom, rangeTo, store.ianaTimezone);
      const [rows, gaps, daily] = await Promise.all([
        this.repository.deliveryRows(storeId, window.instantFrom, window.instantTo, store.ianaTimezone, now),
        this.repository.orderGap(storeId, window.instantFrom, window.instantTo),
        this.repository.orderGapDaily?.(storeId, window.instantFrom, window.instantTo, store.ianaTimezone) ?? Promise.resolve([]),
      ]);
      return { rows, gaps, daily, days: datesBetween(rangeFrom, rangeTo) };
    };
    const [current, destinations] = await Promise.all([read(from, to), this.repository.destinations(storeId)]);
    const wanted = query.provider === 'ALL' ? DELIVERY_PROVIDERS : DELIVERY_PROVIDERS.filter((p) => p === query.provider);

    let previous: { range: { from: string; to: string }; providers: PreviousPurchases[] } | null = null;
    if (query.compare) {
      const previousTo = addDateDays(from, -1);
      const previousFrom = addDateDays(previousTo, -(days.length - 1));
      const before = await read(previousFrom, previousTo);
      previous = {
        range: { from: previousFrom, to: previousTo },
        providers: wanted.map((provider) => {
          const health = providerHealth(provider, before.rows, before.gaps.find((g) => g.provider === provider), destinations.find((d) => d.provider === provider), before.days);
          return { provider, purchases: health.purchases, purchaseGap: health.purchaseGap };
        }),
      };
    }

    const providers = wanted.map((provider) => ({
      ...providerLabel(provider),
      ...providerHealth(provider, current.rows, current.gaps.find((g) => g.provider === provider), destinations.find((d) => d.provider === provider), days, current.daily),
    }));
    return {
      contractVersion: DELIVERY_HEALTH_CONTRACT_VERSION,
      range: { from, to, timezone: store.ianaTimezone, days: days.length },
      lateAfterHours: LATE_AFTER_HOURS,
      providers,
      previous,
      notes: DELIVERY_HEALTH_NOTES,
    };
  }
}

export const deliveryHealthService = new DeliveryHealthService();
export type DeliveryHealthRead = Awaited<ReturnType<DeliveryHealthService['read']>>;
