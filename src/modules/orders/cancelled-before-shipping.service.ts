import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { resolveAnalyticsWindows } from '../../lib/store-dates.js';
import { cancelledBreakdown } from './cancelled-before-shipping.js';
import { CancelledOrdersRepository } from './cancelled-before-shipping.repository.js';

export const cancelledQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type CancelledQuery = z.infer<typeof cancelledQuerySchema>;

/** Orders cancelled before shipping, by reason, against the previous period (AHM-308). Same in both courier modes: it is before any shipment exists. */
export class CancelledBeforeShippingService {
  constructor(
    private readonly repository: Pick<CancelledOrdersRepository, 'store' | 'period'> = new CancelledOrdersRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(storeId: string, query: CancelledQuery) {
    const store = await this.repository.store(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const windows = resolveAnalyticsWindows(query, store.ianaTimezone, this.now());
    const [current, previous] = await Promise.all([
      this.repository.period(storeId, windows.current.instantFrom, windows.current.instantTo),
      this.repository.period(storeId, windows.comparison.instantFrom, windows.comparison.instantTo),
    ]);
    return { range: { from: windows.current.fromDate, to: windows.current.toDate }, ...cancelledBreakdown(current, previous) };
  }
}

export const cancelledBeforeShippingService = new CancelledBeforeShippingService();
