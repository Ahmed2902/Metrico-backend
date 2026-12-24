import { describe, expect, it, vi } from 'vitest';

import { cashBalanceSchema, cashForecastQuerySchema, cashSettingsSchema } from '../../../src/modules/business-performance/cash-settings.schema.js';
import { CashSettingsService } from '../../../src/modules/business-performance/cash-settings.service.js';

const balance = (over: Record<string, unknown> = {}) => ({ id: 'b1', amount: 1000, currencyCode: 'EGP', asOfDate: '2026-03-09', note: null, createdAt: new Date('2026-03-09T10:00:00Z'), ...over });
function setup(over: { settings?: unknown; balances?: unknown[]; rate?: number | null } = {}) {
  const repository = {
    storeInfo: vi.fn().mockResolvedValue({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }),
    settings: vi.fn().mockResolvedValue(over.settings ?? null),
    saveSettings: vi.fn().mockResolvedValue(undefined),
    balances: vi.fn().mockResolvedValue(over.balances ?? []),
    addBalance: vi.fn().mockImplementation(async (_s: string, _u: string, input: Record<string, unknown>) => balance(input)),
  };
  const convert = vi.fn().mockImplementation(async (amount: number, from: string, to: string) => (from === to ? amount : over.rate == null ? null : amount * over.rate));
  // 23:30 UTC on 9 March is already 10 March in Cairo.
  return { repository, convert, service: new CashSettingsService(repository as never, convert, () => new Date('2026-03-09T23:30:00Z')) };
}

describe('cash settings and balances', () => {
  it('answers nulls before anything is entered: no delay is guessed', async () => {
    expect(await setup().service.settings('s1')).toEqual({ codPayoutDelayDays: null, cardPayoutDelayDays: null, lowCashLevel: null });
    expect(await setup().service.current('s1')).toBeNull();
  });

  it('saves only what was sent, null included, and nothing for an empty body', async () => {
    const { service, repository } = setup({ settings: { codPayoutDelayDays: 7, cardPayoutDelayDays: null, lowCashLevel: 500, currencyCode: 'EGP' } });
    expect(await service.saveSettings('s1', 'u1', cashSettingsSchema.parse({ cardPayoutDelayDays: null }))).toEqual({ codPayoutDelayDays: 7, cardPayoutDelayDays: null, lowCashLevel: 500 });
    expect(repository.saveSettings).toHaveBeenCalledWith('s1', 'u1', 'EGP', { cardPayoutDelayDays: null });
    await service.saveSettings('s1', 'u1', cashSettingsSchema.parse({}));
    expect(repository.saveSettings).toHaveBeenCalledTimes(1);
  });

  it('refuses a balance dated after the store’s own today, and accepts an overdraft for today', async () => {
    const { service, repository } = setup();
    await expect(service.addBalance('s1', 'u1', cashBalanceSchema.parse({ amount: 5, asOfDate: '2026-03-11' }))).rejects.toMatchObject({ statusCode: 400, code: 'CASH_BALANCE_DATE_IN_FUTURE' });
    expect(repository.addBalance).not.toHaveBeenCalled();
    expect(await service.addBalance('s1', 'u1', cashBalanceSchema.parse({ amount: -250.5, asOfDate: '2026-03-10', note: ' overdraft ' }))).toEqual({ id: 'b1', amount: -250.5, asOfDate: '2026-03-10', note: 'overdraft', createdAt: '2026-03-09T10:00:00.000Z' });
    expect(repository.addBalance).toHaveBeenCalledWith('s1', 'u1', { amount: -250.5, asOfDate: '2026-03-10', note: 'overdraft', currencyCode: 'EGP' });
  });

  it('converts what was saved in an earlier store currency, and answers null without a rate', async () => {
    const saved = { settings: { codPayoutDelayDays: 3, cardPayoutDelayDays: 2, lowCashLevel: 10, currencyCode: 'USD' }, balances: [balance({ currencyCode: 'USD', amount: 100 })] };
    const known = setup({ ...saved, rate: 50 });
    expect((await known.service.settings('s1')).lowCashLevel).toBe(500);
    expect(await known.service.current('s1')).toEqual({ amount: 5000, asOfDate: '2026-03-09', currency: 'USD' });
    expect(known.convert).toHaveBeenCalledWith(100, 'USD', 'EGP', '2026-03-09');
    const unknown = setup(saved);
    expect((await unknown.service.settings('s1')).lowCashLevel).toBeNull();
    expect((await unknown.service.balances('s1')).items[0]!.amount).toBeNull();
    expect((await unknown.service.current('s1'))!.amount).toBeNull();
  });

  it('checks every value that comes in', () => {
    for (const bad of [{ codPayoutDelayDays: -1 }, { codPayoutDelayDays: 1.5 }, { cardPayoutDelayDays: 61 }, { lowCashLevel: -1 }, { storeId: 'x' }, { codPayoutDelayDays: '7' }]) expect(cashSettingsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    for (const bad of [{ asOfDate: '2026-03-01' }, { amount: 1 }, { amount: 1, asOfDate: '2026-02-30' }, { amount: Infinity, asOfDate: '2026-03-01' }, { amount: 1, asOfDate: '2026-03-01', storeId: 'x' }]) expect(cashBalanceSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(cashForecastQuerySchema.parse({})).toEqual({ weeks: 13, includeSuggested: false, adSpendChangePercent: 0 });
    for (const bad of [{ weeks: '3' }, { weeks: '14' }, { includeSuggested: 'yes' }, { adSpendChangePercent: '-101' }, { adSpendChangePercent: '201' }]) expect(cashForecastQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});
