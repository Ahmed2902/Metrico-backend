import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveFxRate, type FxObservation } from '../../../../src/modules/fx/fx-rates.js';

let observations: FxObservation[] = [];
vi.mock('../../../../src/modules/fx/index.js', () => ({
  fxService: { ratesBetween: async (from: string, to: string) => (date: string) => resolveFxRate(observations.filter((o) => o.rateDate <= date), from, to, date) },
}));
const { inStoreCurrency, ratesKnownThrough } = await import('../../../../src/modules/advertising/read/ad-currency.js');
const { adChannelFreshness, adFreshnessNotes } = await import('../../../../src/modules/advertising/read/ad-spend-freshness.js');

const rate = (rateDate: string, value: string): FxObservation => ({ base: 'EGP', quote: 'USD', rateDate, rate: value, version: 1, fetchedAt: new Date(`${rateDate}T20:00:00Z`) });
const row = (date: string, spend: number, currency = 'EGP') => ({ date, currency, spend, conversionValue: spend * 3 as number | null });
// A Tuesday.
const NOW = new Date('2026-03-10T09:00:00Z');

describe('ad spend of an account in another currency', () => {
  beforeEach(() => {
    observations = [rate('2026-03-05', '0.02'), rate('2026-03-06', '0.025'), rate('2026-03-09', '0.03')];
  });

  it('is converted at the rate of the day it was spent, and a weekend uses the last rate before it', async () => {
    const rows = await inStoreCurrency([row('2026-03-05', 100), row('2026-03-07', 100), row('2026-03-09', 100), row('2026-03-05', 7, 'USD')], 'USD', NOW);
    expect(rows.map((r) => [r.currency, Math.round(r.spend * 100) / 100, Math.round(r.conversionValue! * 100) / 100])).toEqual([['USD', 2, 6], ['USD', 2.5, 7.5], ['USD', 3, 9], ['USD', 7, 21]]);
  });

  it('leaves out a day whose rate is not out yet, and says up to which day spend is known', async () => {
    expect(await inStoreCurrency([row('2026-03-10', 100)], 'USD', NOW)).toEqual([]);
    expect(await ratesKnownThrough('EGP', 'USD', NOW)).toBe('2026-03-09');
    observations = observations.slice(0, 2);
    const through = await ratesKnownThrough('EGP', 'USD', NOW);
    expect(through).toBe('2026-03-08');
    const channels = adChannelFreshness([{ provider: 'META', connected: true, readAt: NOW, readFrom: null, converted: { currencies: ['EGP'], through: through! } }], '2026-03-10', 'UTC');
    expect(channels[0]).toMatchObject({ state: 'CURRENT', knownThrough: '2026-03-08', convertedFrom: ['EGP'] });
    expect(adFreshnessNotes(channels, '2026-03-01', '2026-03-10').map((n) => n.code)).toEqual(['AD_SPEND_NOT_READ_YET', 'AD_SPEND_CONVERTED']);
  });

  it('keeps a past weekday without a rate in its own currency, so it counts as unknown', async () => {
    observations = [rate('2026-03-02', '0.02'), rate('2026-03-09', '0.03')];
    expect(await inStoreCurrency([row('2026-03-04', 100)], 'USD', NOW)).toEqual([row('2026-03-04', 100)]);
  });

  it('converts nothing when there are no rates at all', async () => {
    observations = [];
    expect(await ratesKnownThrough('EGP', 'USD', NOW)).toBeNull();
    expect(await inStoreCurrency([row('2026-03-10', 100)], 'USD', NOW)).toEqual([row('2026-03-10', 100)]);
  });
});
