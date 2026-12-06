import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { EGYPT_GOVERNORATES } from './egypt-governorates.js';
import { RegionRepository } from './region.repository.js';
import { regionHierarchy, UNKNOWN_REGION } from './region-normaliser.js';

const BY_KEY = new Map(EGYPT_GOVERNORATES.map((g) => [`EG-${g.code}`, g]));

export class RegionService {
  constructor(
    private readonly repository: RegionRepository = new RegionRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  hierarchy() {
    return regionHierarchy();
  }

  /**
   * Orders per region for a period. Names and counts only: no order, customer or address is returned. Orders whose
   * region was not synced (no address access, or synced before region capture) count as "Unknown region" with a
   * separate `notSynced` figure so the gap is visible instead of looking like a small region.
   */
  async summary(storeId: string, range: { from?: string; to?: string; days: number }) {
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    const from = range.from ?? addDateDays(today, -(range.days - 1));
    const to = range.to ?? today;
    const window = dateWindow(from, to, store.ianaTimezone);
    const counts = await this.repository.orderCounts(storeId, window.instantFrom, window.instantTo);

    const regions = new Map<string, { key: string | null; name: string; nameAr: string | null; orders: number }>();
    let unknown = 0;
    for (const row of counts.rows) {
      const g = row.regionKey ? BY_KEY.get(row.regionKey) : undefined;
      if (g && row.regionKey) {
        const existing = regions.get(row.regionKey) ?? { key: row.regionKey, name: g.name, nameAr: g.nameAr, orders: 0 };
        existing.orders += row.orders;
        regions.set(row.regionKey, existing);
      } else unknown += row.orders;
    }
    const notSynced = Math.max(0, counts.total - counts.withRegionRow);
    return {
      range: { from, to, timezone: store.ianaTimezone },
      orders: counts.total,
      regions: [...regions.values()].sort((a, b) => b.orders - a.orders || a.name.localeCompare(b.name)),
      unknownRegion: { name: UNKNOWN_REGION, orders: unknown + notSynced, notSynced },
    };
  }
}

export const regionService = new RegionService();
