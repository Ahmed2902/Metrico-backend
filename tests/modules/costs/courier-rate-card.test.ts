import { describe, expect, it } from 'vitest';

import { cardHasRates, EMPTY_RATES, expectedCodFee, rateCardAt, ratesFor, type RateCardRow } from '../../../src/modules/costs/courier-rate-card.js';

const card = (over: Partial<RateCardRow> = {}): RateCardRow => ({
  id: 'c1',
  currencyCode: 'EGP',
  effectiveFrom: new Date('2026-11-01T00:00:00Z'),
  effectiveUntil: null,
  defaults: { deliveryFee: 60, returnFee: 30, codFlat: 10, codPercent: null },
  regions: {},
  ...over,
});

describe('rate card resolution (AHM-275)', () => {
  it('picks the card in force at the parcel date, and none before the first starts', () => {
    const old = card({ id: 'old', effectiveFrom: new Date('2026-10-01T00:00:00Z'), effectiveUntil: new Date('2026-11-01T00:00:00Z') });
    const now = card({ id: 'new' });
    expect(rateCardAt([old, now], new Date('2026-10-15T00:00:00Z'))?.id).toBe('old');
    expect(rateCardAt([old, now], new Date('2026-11-01T00:00:00Z'))?.id).toBe('new');
    expect(rateCardAt([old, now], new Date('2026-09-01T00:00:00Z'))).toBeNull();
  });

  it('a region keeps its own fee and falls back to the card default for the rest', () => {
    const c = card({ regions: { 'EG-ALX': { ...EMPTY_RATES, deliveryFee: 80 } } });
    expect(ratesFor(c, 'EG-ALX')).toEqual({ deliveryFee: 80, returnFee: 30, codFlat: 10, codPercent: null });
    expect(ratesFor(c, 'EG-C')).toEqual(c.defaults);
    expect(ratesFor(c, null)).toEqual(c.defaults);
  });

  it('a region that sets a COD percentage replaces the default flat COD fee, never mixes with it', () => {
    const c = card({ regions: { 'EG-ALX': { ...EMPTY_RATES, codPercent: 2 } } });
    expect(ratesFor(c, 'EG-ALX')).toMatchObject({ codFlat: null, codPercent: 2 });
  });

  it('expects a flat COD fee, or a percentage of the cash, and nothing when the cash amount is unknown', () => {
    expect(expectedCodFee({ codFlat: 12, codPercent: null }, null)).toBe(12);
    expect(expectedCodFee({ codFlat: null, codPercent: 2.5 }, 800)).toBe(20);
    expect(expectedCodFee({ codFlat: null, codPercent: 2.5 }, null)).toBeNull();
    expect(expectedCodFee({ codFlat: null, codPercent: null }, 800)).toBeNull();
  });

  it('knows whether a card has anything to compare', () => {
    expect(cardHasRates(card({ defaults: EMPTY_RATES }))).toBe(false);
    expect(cardHasRates(card({ defaults: EMPTY_RATES, regions: { 'EG-C': { ...EMPTY_RATES, returnFee: 20 } } }))).toBe(true);
  });
});
