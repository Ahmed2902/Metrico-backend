import { describe, expect, it } from 'vitest';

import {
  convertAmount,
  fxObservationKey,
  multiplyDecimal,
  resolveFxRate,
  sumInCurrency,
  type FxObservation,
} from '../../../src/modules/fx/fx-rates.js';

const obs = (
  rateDate: string,
  rate: string,
  version = 1,
  fetchedAt = `${rateDate}T08:00:00Z`,
  base = 'USD',
  quote = 'EGP',
): FxObservation => ({ base, quote, rateDate, rate, version, fetchedAt: new Date(fetchedAt) });

// 2026-11-27 is a Friday, 2026-11-28 Saturday, 2026-11-29 Sunday, 2026-11-30 Monday.
const rates = [obs('2026-11-26', '48.10'), obs('2026-11-27', '48.25')];

describe('FXT-FX-001 rate resolution', () => {
  it('returns the exact-date observation as FRESH', () => {
    expect(resolveFxRate(rates, 'USD', 'EGP', '2026-11-27')).toMatchObject({
      quality: 'FRESH',
      rate: '48.25',
      rateDate: '2026-11-27',
    });
  });

  it('carries a weekend forward with the original provider date', () => {
    expect(resolveFxRate(rates, 'USD', 'EGP', '2026-11-29')).toMatchObject({
      quality: 'STALE_CARRIED_FORWARD',
      rate: '48.25',
      rateDate: '2026-11-27',
    });
  });

  it('carries a listed public holiday forward', () => {
    const holiday = new Set(['2026-11-27']);
    const r = resolveFxRate([obs('2026-11-26', '48.10')], 'USD', 'EGP', '2026-11-27', {
      nonPublicationDates: holiday,
    });
    expect(r).toMatchObject({ quality: 'STALE_CARRIED_FORWARD', rateDate: '2026-11-26' });
  });

  it('marks a missing weekday Unavailable with no silent carry-forward', () => {
    expect(resolveFxRate(rates, 'USD', 'EGP', '2026-11-30')).toMatchObject({
      quality: 'UNAVAILABLE',
      reason: 'MISSING_WEEKDAY_RATE',
    });
  });

  it('marks unsupported pairs Unavailable', () => {
    expect(resolveFxRate(rates, 'USD', 'XXX', '2026-11-27')).toMatchObject({
      quality: 'UNAVAILABLE',
      reason: 'NO_RATE_FOR_PAIR',
    });
  });

  it('treats same-currency as rate 1', () => {
    expect(resolveFxRate([], 'egp', 'EGP', '2026-11-27')).toMatchObject({
      quality: 'FRESH',
      rate: '1',
    });
  });
});

describe('FXT-FX-001 versions', () => {
  const corrected = [...rates, obs('2026-11-27', '48.30', 2, '2026-11-28T09:00:00Z')];

  it('uses the newest version by default', () => {
    expect(resolveFxRate(corrected, 'USD', 'EGP', '2026-11-27')).toMatchObject({
      rate: '48.30',
      version: 2,
    });
  });

  it('reproduces a past calculation with asOf', () => {
    expect(
      resolveFxRate(corrected, 'USD', 'EGP', '2026-11-27', {
        asOf: new Date('2026-11-27T12:00:00Z'),
      }),
    ).toMatchObject({ rate: '48.25', version: 1 });
  });

  it('builds one idempotency key per source/pair/date/version', () => {
    expect(fxObservationKey(rates[1]!)).toBe(fxObservationKey({ ...rates[1]! }));
    expect(fxObservationKey(rates[1]!)).not.toBe(fxObservationKey(corrected[2]!));
  });
});

describe('FXT-FX-001 conversion', () => {
  it('keeps full precision without float error', () => {
    expect(multiplyDecimal('0.1', '3')).toBe('0.3');
    expect(multiplyDecimal('100', '48.25')).toBe('4825');
  });

  it('converts and reports the rate used', () => {
    const c = convertAmount('10', 'USD', 'EGP', '2026-11-29', rates);
    expect(c).toMatchObject({ status: 'AVAILABLE', amount: '482.5', currency: 'EGP' });
  });

  it('is unavailable for a null amount or a missing rate', () => {
    expect(convertAmount(null, 'USD', 'EGP', '2026-11-27', rates).status).toBe('UNAVAILABLE');
    expect(convertAmount('5', 'USD', 'EGP', '2026-11-30', rates).status).toBe('UNAVAILABLE');
  });

  it('withholds a mixed-currency total when any rate is missing', () => {
    const items = [
      { amount: '10', currency: 'USD', date: '2026-11-27' },
      { amount: '10', currency: 'EGP', date: '2026-11-27' },
    ];
    expect(sumInCurrency(items, 'EGP', rates)).toEqual({ status: 'AVAILABLE', amount: '492.5' });
    expect(
      sumInCurrency([...items, { amount: '1', currency: 'EUR', date: '2026-11-27' }], 'EGP', rates),
    ).toMatchObject({
      status: 'UNAVAILABLE',
    });
  });
});
