/**
 * How many units to order:
 *
 *   demand over (lead time + safety buffer + coverDays), minus available stock, minus stock already coming, never below 0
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
  /** Below zero when the variant is oversold: those units are owed to customers, so they are ordered too. */
  available: number;
  /** Units already on their way or already planned. */
  coming: number;
}

/** Units the period needs, before any stock is taken off. The small tolerance stops a floating-point tail from adding a unit. */
export function unitsNeeded(input: Pick<SuggestedUnitsInput, 'unitsPerDay' | 'leadTimeDays' | 'safetyBufferDays' | 'coverDays'>): number {
  const days = input.leadTimeDays + input.safetyBufferDays + (input.coverDays ?? DEFAULT_COVER_DAYS);
  return Math.ceil(input.unitsPerDay * days - 1e-9);
}

export function suggestedUnits(input: SuggestedUnitsInput): number {
  if (input.unitsPerDay <= 0) return 0;
  return Math.max(0, unitsNeeded(input) - input.available - input.coming);
}
