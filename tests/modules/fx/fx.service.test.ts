import { describe, expect, it, vi } from 'vitest';

import type { FxRepository, FxStoredRow } from '../../../src/modules/fx/fx.repository.js';
import { FxService } from '../../../src/modules/fx/fx.service.js';

function setup(stored: FxStoredRow[] = [], rows: unknown[] = []) {
  const inserted: Array<{ rate: string; version: number; rateDate: string }> = [];
  const repository = {
    currenciesInUse: vi.fn().mockResolvedValue(['USD', 'EGP']),
    storeTimezones: vi.fn().mockResolvedValue(['Africa/Cairo']),
    latestVersions: vi.fn().mockResolvedValue(stored),
    insertObservations: vi.fn(async (r: typeof inserted) => {
      inserted.push(...r);
      return r.length;
    }),
    firstForeignAdDay: vi.fn().mockResolvedValue(null),
    firstRateDay: vi.fn().mockResolvedValue(null),
    observationsFor: vi.fn().mockResolvedValue([]),
  } as unknown as FxRepository;
  // The fixture rows are USD-based; the EGP-based request returns nothing.
  const fetchRates = vi.fn(async (url: string) => (url.includes('base=USD') ? rows : []));
  const service = new FxService(repository, fetchRates, () => new Date('2026-12-02T10:00:00Z'));
  return { service, inserted, fetchRates, repository };
}

const row = (date: string, quote: string, rate: number) => ({ date, base: 'USD', quote, rate });

describe('FxService.refresh', () => {
  it('inserts new dates as version 1', async () => {
    const { service, inserted } = setup([], [row('2026-12-01', 'EGP', 48.25)]);
    await service.refresh();
    expect(inserted).toEqual([expect.objectContaining({ rate: '48.25', version: 1, base: 'USD' })]);
  });

  it('skips an unchanged rate, so a repeat refresh is idempotent', async () => {
    const stored = [
      { base: 'USD', quote: 'EGP', rateDate: '2026-12-01', rate: '48.25', version: 1 },
    ];
    const { service, inserted } = setup(stored, [row('2026-12-01', 'EGP', 48.25)]);
    await service.refresh();
    expect(inserted).toEqual([]);
  });

  it('stores a corrected rate as the next version', async () => {
    const stored = [
      { base: 'USD', quote: 'EGP', rateDate: '2026-12-01', rate: '48.25', version: 1 },
    ];
    const { service, inserted } = setup(stored, [row('2026-12-01', 'EGP', 48.3)]);
    await service.refresh();
    expect(inserted).toEqual([expect.objectContaining({ rate: '48.3', version: 2 })]);
  });

  it('leaves rates unchanged when the source is down', async () => {
    const { service, inserted, fetchRates } = setup();
    fetchRates.mockRejectedValue(new Error('down'));
    await expect(service.refresh()).resolves.toEqual({ inserted: 0 });
    expect(inserted).toEqual([]);
  });

  it('does nothing with fewer than two currencies', async () => {
    const { service, repository, fetchRates } = setup();
    (repository.currenciesInUse as ReturnType<typeof vi.fn>).mockResolvedValue(['EGP']);
    await service.refresh();
    expect(fetchRates).not.toHaveBeenCalled();
  });
});

describe('FxService.refresh for older ad spend', () => {
  it('asks once for the rates back to the first day an account spent in another currency', async () => {
    const { service, fetchRates, repository } = setup([], []);
    vi.mocked(repository.firstForeignAdDay).mockImplementation(async (currency: string) => (currency === 'EGP' ? '2026-02-01' : null));
    vi.mocked(repository.firstRateDay).mockResolvedValue('2026-11-25');
    await service.refresh();
    const asked = fetchRates.mock.calls.map(([url]) => url).filter((url) => url.includes('base=EGP')).map((url) => url.slice(url.indexOf('from=')));
    expect(asked).toEqual(['from=2026-11-25&to=2026-12-02', 'from=2026-05-29&to=2026-11-25', 'from=2026-01-25&to=2026-05-29']);
    vi.mocked(repository.firstRateDay).mockResolvedValue('2026-01-27');
    fetchRates.mockClear();
    await service.refresh();
    expect(fetchRates).toHaveBeenCalledTimes(2);
  });
});

describe('FxService.nextRefreshAt', () => {
  it('returns the next 03:00 in the store timezone', async () => {
    const { service } = setup();
    // 2026-12-02 10:00Z is after 03:00 Cairo (01:00Z), so the next one is on Dec 3.
    expect((await service.nextRefreshAt()).toISOString()).toBe('2026-12-03T01:00:00.000Z');
  });
});

describe('FxService.convertBetween', () => {
  it('gives the same as convert, and reads the rates of a pair once', async () => {
    const { service, repository } = setup();
    const all = ['2026-01-05', '2026-01-06', '2026-01-20', '2026-02-02'].map((rateDate, i) => ({ base: 'USD', quote: 'EGP', rateDate, rate: String(48 + i), version: 1, fetchedAt: new Date('2026-02-03'), publishedAt: null }));
    vi.mocked(repository.observationsFor).mockImplementation(async (_b, _q, from, to) => all.filter((o) => o.rateDate >= from && o.rateDate <= to) as never);
    const days = ['2026-01-01', '2026-01-06', '2026-01-10', '2026-01-19', '2026-01-20', '2026-02-01', '2026-02-04'];
    const one = [];
    for (const day of days) one.push(await service.convert('100', 'USD', 'EGP', day));
    vi.mocked(repository.observationsFor).mockClear();
    const convert = service.convertBetween(days[0]!, days.at(-1)!);
    expect(await Promise.all(days.map((day) => convert('100', 'USD', 'EGP', day)))).toEqual(one);
    expect(repository.observationsFor).toHaveBeenCalledTimes(1);
    expect(one.some((r) => r.status === 'AVAILABLE') && one.some((r) => r.status === 'UNAVAILABLE')).toBe(true);
  });
});
