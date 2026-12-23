import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { PrismaReturnsStore, RETURNS_LIMIT, type ReturnsStore } from './returns.repository.js';
import { resolveAnalyticsWindows } from '../../lib/store-dates.js';
import { returnsBreakdown } from './return-reasons.js';


export const returnsQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type ReturnsQuery = z.infer<typeof returnsQuerySchema>;


/** Why parcels come back, who caused it, what it costs and where (AHM-311). Read-only; no buyer or driver data. */
export class ReturnsService {
  constructor(
    private readonly data: ReturnsStore = new PrismaReturnsStore(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(storeId: string, query: ReturnsQuery) {
    const store = await this.data.store(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    if (!(await this.data.courierConnected(storeId))) {
      return { courierConnected: false as const, note: 'Connect a courier to see why parcels come back.' };
    }
    const windows = resolveAnalyticsWindows(query, store.ianaTimezone, this.now());
    const [current, previous] = await Promise.all([
      this.data.closed(storeId, windows.current.instantFrom, windows.current.instantTo, store.ianaTimezone),
      this.data.closed(storeId, windows.comparison.instantFrom, windows.comparison.instantTo, store.ianaTimezone),
    ]);
    return {
      courierConnected: true as const,
      label: 'Reasons are read from the courier’s own wording and are built against mocked data until a Bosta account confirms it.',
      currency: store.currencyCode,
      window: { from: windows.current.fromDate, to: windows.current.toDate },
      previousWindow: { from: windows.comparison.fromDate, to: windows.comparison.toDate },
      ...returnsBreakdown(current, previous),
      mayBeIncomplete: current.length >= RETURNS_LIMIT || previous.length >= RETURNS_LIMIT,
    };
  }
}

export const returnsService = new ReturnsService();
