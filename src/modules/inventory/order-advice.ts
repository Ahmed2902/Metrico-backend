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
  units: number;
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

/** Null when there is no sales pace or no stock figure to work from. */
export function orderAdvice(f: Forecast, coverDays: number): OrderAdvice | null {
  if (f.stock === null || f.unitsPerDay === null || f.unitsPerDay <= 0) return null;
  const ordered = f.onOrder?.ordered ?? 0;
  const planned = f.onOrder?.planned ?? 0;
  const onTheWay = Math.max(f.stock.incoming, ordered);
  const coming = Math.max(f.stock.incoming, ordered + planned);
  const base = { unitsPerDay: f.unitsPerDay, leadTimeDays: f.planning.leadTimeDays, safetyBufferDays: f.planning.safetyBufferDays, coverDays, available: f.stock.available };
  const units = suggestedUnits({ ...base, coming });
  const need: OrderNeed = units > 0 ? 'ORDER' : suggestedUnits({ ...base, coming: onTheWay }) > 0 ? 'PLACE_PLANNED' : suggestedUnits({ ...base, coming: 0 }) > 0 ? 'COMING' : 'NONE';
  return { units, need, needed: unitsNeeded(base), coming, onTheWay, planned };
}

/** One plain explanation of the number. It never says "order 0 units". */
export function orderReason(advice: OrderAdvice, f: Forecast, coverDays: number, today: string): string {
  const say = (): string => {
    // A plan is not an order: a variant that has to be reordered now stays that way until the planned order is placed.
    if (advice.need === 'PLACE_PLANNED' || (advice.units === 0 && advice.planned > 0 && f.status === 'REORDER_NOW')) return `${advice.planned} units are planned but not ordered. Place the order by ${f.reorderDate ?? 'today'}.`;
    if (advice.need === 'COMING') return `${advice.onTheWay} units are already coming, so nothing more is needed. Confirm they arrive before ${f.stockOutDate ?? 'the stock runs out'}.`;
    if (advice.need === 'NONE') return 'The stock available already covers this period.';
    const planned = advice.planned > 0 ? ` Place the ${advice.planned} units already planned as well: they are not in that number.` : '';
    return `At ${round(f.unitsPerDay!)} units a day, ${advice.needed} units cover the ${f.planning.leadTimeDays}-day lead time, the ${f.planning.safetyBufferDays}-day safety buffer and ${coverDays} days after that; ${f.stock!.available} are available and ${advice.coming} are already coming or planned.${planned}`;
  };
  // An order that should have arrived may already be on the shelf, and would then be counted twice.
  const expected = f.onOrder?.expectedArrivalDate ?? null;
  return expected !== null && expected < today ? `${say()} An order expected on ${expected} is still open: mark it received if it has arrived, or its units are counted twice.` : say();
}
