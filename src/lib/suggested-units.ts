/**
 * How many units to order:
 *
 *   demand over (days until the order + lead time + safety buffer + coverDays), minus available stock, minus stock already
 *   coming, never below 0
 *
 * The buying plan uses it. It lives in lib so rules in every layer can share the one formula instead of adding another.
 */

/** How long new stock should last after it arrives, when nobody chose another number. */
export const DEFAULT_COVER_DAYS = 30;

export interface SuggestedUnitsInput {
  unitsPerDay: number;
  leadTimeDays: number;
  safetyBufferDays: number;
  coverDays?: number;
  /** Whole days until the order is placed: what sells until then is ordered too. 0, or left out, for an order today. */
  daysUntilOrder?: number;
  /** Below zero when the variant is oversold: those units are owed to customers, so they are ordered too. */
  available: number;
  /** Units already on their way or already planned. */
  coming: number;
}

/** Up to whole units. A stored pace has four decimals, so 24.0002 is 24 and never a unit more. */
export const wholeUnits = (units: number) => Math.ceil(units - 0.01);

/** Units the period needs, before any stock is taken off. */
export function unitsNeeded(input: Pick<SuggestedUnitsInput, 'unitsPerDay' | 'leadTimeDays' | 'safetyBufferDays' | 'coverDays' | 'daysUntilOrder'>): number {
  const days = (input.daysUntilOrder ?? 0) + input.leadTimeDays + input.safetyBufferDays + (input.coverDays ?? DEFAULT_COVER_DAYS);
  return wholeUnits(input.unitsPerDay * days);
}

export function suggestedUnits(input: SuggestedUnitsInput): number {
  if (input.unitsPerDay <= 0) return 0;
  return Math.max(0, unitsNeeded(input) - input.available - input.coming);
}
