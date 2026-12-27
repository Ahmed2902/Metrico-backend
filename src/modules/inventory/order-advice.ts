/**
 * What to order for one variant, in units and in words, for the buying plan. Pure.
 *
 * Stock already coming is the larger of what Shopify reports as incoming and what the merchant has on open purchases here, so
 * one delivery recorded in both places is not counted twice. A planned purchase counts for the quantity, never as "ordered".
 */
import { suggestedUnits, unitsNeeded } from '../../lib/suggested-units.js';
import type { Forecast } from './forecast.model.js';

export type OrderNeed =
  /** Units have to be ordered on top of everything already coming or planned. */
  | 'ORDER'
  /** The purchases already planned are enough, but they are not ordered yet. */
  | 'PLACE_PLANNED'
  /** Stock already on its way is enough. */
  | 'COMING'
  /** The stock available is enough. */
  | 'NONE';

export interface OrderAdvice {
  /** For an order placed on the order date. */
  units: number;
  /** What an order today would need: above 0 when the order date falls inside the cover period. */
  unitsToday: number;
  /** Whole days from today to the order date. */
  daysUntilOrder: number;
  need: OrderNeed;
  /** Units the whole period needs. */
  needed: number;
  /** Counted as already coming: max(Shopify incoming, ordered + planned). */
  coming: number;
  /** The part of it that is really on its way: max(Shopify incoming, ordered). */
  onTheWay: number;
  planned: number;
}

const round = (value: number) => Math.round(value * 100) / 100;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/**
 * Null when there is no sales pace or no stock figure to work from. `listDays` is how many days ahead an order date is still
 * part of the plan, for a reader that looks further than the cover period; the units for an order date are the same either way.
 */
export function orderAdvice(f: Forecast, coverDays: number, today: string, listDays?: number): OrderAdvice | null {
  if (f.stock === null || f.unitsPerDay === null || f.unitsPerDay <= 0) return null;
  const ordered = f.onOrder?.ordered ?? 0;
  const planned = f.onOrder?.planned ?? 0;
  const onTheWay = Math.max(f.stock.incoming, ordered);
  const coming = Math.max(f.stock.incoming, ordered + planned);
  const orderToday = { unitsPerDay: f.unitsPerDay, leadTimeDays: f.planning.leadTimeDays, safetyBufferDays: f.planning.safetyBufferDays, coverDays, available: f.stock.available };
  const unitsToday = suggestedUnits({ ...orderToday, coming });
  // An order date after the cover period is not part of this plan, unless the reader asked to look further.
  const ahead = f.reorderDate === null ? 0 : Math.max(0, daysBetween(today, f.reorderDate));
  const outside = f.status === 'OK' && unitsToday === 0 && (listDays === undefined || ahead > listDays);
  const daysUntilOrder = outside ? 0 : ahead;
  const base = { ...orderToday, daysUntilOrder };
  const units = suggestedUnits({ ...base, coming });
  const need: OrderNeed = units > 0 ? 'ORDER' : suggestedUnits({ ...base, coming: onTheWay }) > 0 ? 'PLACE_PLANNED' : suggestedUnits({ ...base, coming: 0 }) > 0 ? 'COMING' : 'NONE';
  return { units, unitsToday, daysUntilOrder, need, needed: unitsNeeded(base), coming, onTheWay, planned };
}

/**
 * Units a recommendation asks for: the buying plan's own number for its usual cover period, so both say the same. 0 when stock
 * already coming or planned is enough. An order that is due in a few days also covers what sells until then.
 */
export function unitsToOrder(f: Forecast): number {
  if (f.stock === null || f.unitsPerDay === null) return 0;
  return suggestedUnits({
    unitsPerDay: f.unitsPerDay,
    leadTimeDays: f.planning.leadTimeDays,
    safetyBufferDays: f.planning.safetyBufferDays,
    daysUntilOrder: f.status === 'REORDER_SOON' ? Math.floor(f.daysUntilReorder ?? 0) : 0,
    available: f.stock.available,
    coming: Math.max(f.stock.incoming, (f.onOrder?.ordered ?? 0) + (f.onOrder?.planned ?? 0)),
  });
}

/** "1 unit", "2 units". */
export const unitsText = (count: number) => `${count} ${count === 1 ? 'unit' : 'units'}`;
const are = (count: number) => (count === 1 ? 'is' : 'are');

/** Said when an ordered purchase should have arrived: its units may already be on the shelf, and would then be counted twice. Null otherwise. */
export function lateOrderNote(f: Forecast, today: string): string | null {
  const expected = f.onOrder?.expectedArrivalDate ?? null;
  return expected !== null && expected < today ? 'An order that should have arrived is still open: mark it received if it has arrived, or its units are counted twice.' : null;
}

/** One plain explanation of the number. It never says "order 0 units", and it names no date: the screen shows the dates beside it. */
export function orderReason(advice: OrderAdvice, f: Forecast, coverDays: number, today: string): string {
  const say = (): string => {
    const { planned, onTheWay, coming, needed } = advice;
    // A plan is not an order: a variant that has to be reordered now stays that way until the planned order is placed.
    if (advice.need === 'PLACE_PLANNED' || (advice.units === 0 && planned > 0 && f.status === 'REORDER_NOW')) return `${unitsText(planned)} ${are(planned)} planned but not ordered. Place the order.`;
    if (advice.need === 'COMING') return `${unitsText(onTheWay)} ${are(onTheWay)} already coming, so nothing more is needed. Confirm ${onTheWay === 1 ? 'it arrives' : 'they arrive'} before the stock runs out.`;
    if (advice.need === 'NONE') return 'The stock available already covers this period.';
    const place = planned > 0 ? ` Place the ${unitsText(planned)} already planned as well: ${planned === 1 ? 'it is' : 'they are'} not in that number.` : '';
    const { available } = f.stock!;
    const until = advice.daysUntilOrder === 0 ? '' : `the ${advice.daysUntilOrder === 1 ? 'day' : `${advice.daysUntilOrder} days`} until the order date, `;
    return `At ${unitsText(round(f.unitsPerDay!))} a day, ${unitsText(needed)} ${needed === 1 ? 'covers' : 'cover'} ${until}the ${f.planning.leadTimeDays}-day lead time, the ${f.planning.safetyBufferDays}-day safety buffer and ${coverDays} days after that; ${available} ${are(available)} available and ${coming} ${are(coming)} already coming or planned.${place}`;
  };
  const late = lateOrderNote(f, today);
  return late === null ? say() : `${say()} ${late}`;
}
