/**
 * The courier fees the merchant expects (AHM-275). Pure: a card in, the expected fee for a region out.
 *
 * A card has default fees and optional per-region fees. A region's own value wins for each fee on its own; a fee the
 * region does not set falls back to the card default. The cash-on-delivery fee is one pair, flat or a percentage of the
 * cash collected: a region that sets either one replaces the default pair, so a flat default never mixes with a regional
 * percentage. A fee with no expected value is `null` (nothing to compare with), never 0.
 */
export interface RateSet {
  deliveryFee: number | null;
  returnFee: number | null;
  codFlat: number | null;
  /** A percentage of the cash collected: 2.5 means 2.5%. */
  codPercent: number | null;
}

export interface RateCardRow {
  id: string;
  currencyCode: string;
  effectiveFrom: Date;
  effectiveUntil: Date | null;
  defaults: RateSet;
  regions: Record<string, RateSet>;
}

export const EMPTY_RATES: RateSet = { deliveryFee: null, returnFee: null, codFlat: null, codPercent: null };

/** The card in force at `at`: started on or before it and not yet closed. Cards are not allowed to overlap. */
export function rateCardAt<T extends Pick<RateCardRow, 'effectiveFrom' | 'effectiveUntil'>>(cards: T[], at: Date): T | null {
  let found: T | null = null;
  for (const card of cards) {
    if (card.effectiveFrom.getTime() > at.getTime()) continue;
    if (card.effectiveUntil !== null && card.effectiveUntil.getTime() <= at.getTime()) continue;
    if (!found || card.effectiveFrom.getTime() > found.effectiveFrom.getTime()) found = card;
  }
  return found;
}

/** The rates that apply to a region: its own, field by field, over the card default. */
export function ratesFor(card: Pick<RateCardRow, 'defaults' | 'regions'>, regionKey: string | null): RateSet {
  const own = regionKey ? card.regions[regionKey] : undefined;
  if (!own) return card.defaults;
  const ownCod = own.codFlat !== null || own.codPercent !== null;
  return {
    deliveryFee: own.deliveryFee ?? card.defaults.deliveryFee,
    returnFee: own.returnFee ?? card.defaults.returnFee,
    codFlat: ownCod ? own.codFlat : card.defaults.codFlat,
    codPercent: ownCod ? own.codPercent : card.defaults.codPercent,
  };
}

/** The COD fee expected for a parcel, or null when the card has no COD rate or a percentage has no cash amount to apply to. */
export function expectedCodFee(rates: Pick<RateSet, 'codFlat' | 'codPercent'>, codAmount: number | null): number | null {
  if (rates.codFlat !== null) return rates.codFlat;
  if (rates.codPercent !== null && codAmount !== null) return (rates.codPercent / 100) * codAmount;
  return null;
}

/** True when the card has at least one fee, so it can compare something. */
export function cardHasRates(card: Pick<RateCardRow, 'defaults' | 'regions'>): boolean {
  const any = (r: RateSet) => r.deliveryFee !== null || r.returnFee !== null || r.codFlat !== null || r.codPercent !== null;
  return any(card.defaults) || Object.values(card.regions).some(any);
}
