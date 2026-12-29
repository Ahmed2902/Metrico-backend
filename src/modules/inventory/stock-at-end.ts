import { dateWindow } from '../../lib/store-dates.js';
import { dailyStockSeries, resolveLocationRules } from './inventory.model.js';
import { InventoryRepository } from './inventory.repository.js';

const repository = new InventoryRepository();

/** Units of each variant that could be sold at the end of one store day. A variant that is not tracked, or was not counted yet, is not in the map: not known. */
export async function stockAtEndOf(storeId: string, timeZone: string, variantIds: string[], date: string): Promise<Map<string, number>> {
  const [items, locations] = await Promise.all([repository.trackedItems(storeId, variantIds), repository.locations(storeId)]);
  const end = dateWindow(date, date, timeZone).instantTo;
  const snapshots = await repository.snapshotsBulk(items.map((i) => i.id), end, end);
  const rules = resolveLocationRules(locations);
  return new Map(
    items.flatMap((item): Array<[string, number]> => {
      const { available } = dailyStockSeries({ dates: [date], dayEnds: [end], snapshots: snapshots.get(item.id) ?? [], rules })[0]!;
      return available === null ? [] : [[item.variantId, Math.max(0, available)]];
    }),
  );
}
