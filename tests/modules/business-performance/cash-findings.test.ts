import { describe, expect, it, vi } from 'vitest';

import { cashFindingDrafts } from '../../../src/modules/business-performance/cash-findings.js';
import { createCashFindingSource } from '../../../src/modules/business-performance/cash-findings.source.js';
import type { CashForecast } from '../../../src/modules/business-performance/cash-forecast.service.js';
import { findingRegistry } from '../../../src/modules/intelligence/index.js';

const TODAY = '2026-03-10';
const on = { isEnabledOrThrow: async () => true };
const FROM = ['2026-03-10', '2026-03-15', '2026-03-22', '2026-03-29'];
const TO = ['2026-03-14', '2026-03-21', '2026-03-28', '2026-04-04'];
type Payment = CashForecast['weeks'][number]['stockPayments'][number];
/** Closings 400, -300, -700, -100: short from the week of 15 March, lowest the week after, 700 missing. */
function forecast(over: { closings?: Array<number | null>; state?: 'BELOW_ZERO' | 'BELOW_LEVEL' | 'OK' | 'UNKNOWN'; week?: string; shortBy?: number; age?: number; payments?: Array<[number, Partial<Payment>]>; ads?: number; level?: number | null; courier?: boolean } = {}): CashForecast {
  const closings = over.closings ?? [400, -300, -700, -100];
  const low = Math.min(...closings.filter((c) => c !== null));
  const weeks = closings.map((closing, i) => ({
    from: FROM[i]!, to: TO[i]!, closing, opening: 0, net: 0,
    in: { cod: 0, card: 0, total: 0 }, out: { adSpend: over.ads ?? 400, stock: 0, shippingAndFees: 0, refunds: 0, fixedCosts: 0, oneOffs: 0, total: 0 },
    stockPayments: (over.payments ?? []).filter(([week]) => week === i).map(([, p]) => ({ purchaseId: 'p1', supplierName: 'Nile', label: 'BALANCE', dueDate: '2026-03-17', amount: 500, suggested: false, ...p })),
  }));
  return {
    currency: 'EGP', today: TODAY, weeks, balance: { amount: 1000, asOfDate: TODAY, ageDays: over.age ?? 0 },
    settings: { codPayoutDelayDays: 7, cardPayoutDelayDays: 2, lowCashLevel: over.level ?? null }, courier: { connected: over.courier ?? true },
    lowest: { week: FROM[closings.indexOf(low)]!, closing: low },
    warning: { state: over.state ?? 'BELOW_ZERO', week: over.week ?? '2026-03-15', shortBy: over.shortBy ?? 700, message: 'Cash goes below zero.' }, assumptions: [], missing: [],
  } as CashForecast;
}

describe('cash_runs_low', () => {
  it('names the supplier payment to move past the last short week, and what is still missing', () => {
    const [draft, ...others] = cashFindingDrafts(forecast({ payments: [[1, {}], [0, { supplierName: 'Delta', amount: 90, dueDate: '2026-03-12' }]] }));
    expect(others).toEqual([]);
    expect(draft).toMatchObject({ ruleId: 'cash_runs_low', severity: 'HIGH', summary: 'Cash goes below zero.', evidence: { shortBy: 700, lowestBalance: -700, lowestWeek: '2026-03-22', firstShortWeek: '2026-03-15', paymentAmount: 500 } });
    // 700 short, 500 moved: 200 left by the end of the lowest week. The last short week ends on 4 April.
    expect(draft!.suggestedAction).toBe('Ask Nile to take the EGP 500.00 due 17 Mar after 4 Apr. That leaves EGP 200.00 to find by 28 Mar.');
    expect(draft!.decision).toMatchObject({ action: 'HOLD', target: { type: 'CASH_BALANCE' }, moneyAtStake: { low: 700, expected: 700, high: 700, currency: 'EGP', horizonDays: 18 } });
    expect(draft!.decision!.moneyAtStake!.basis).toMatch(/not a loss\.$/);
  });

  it('does not offer a payment that is already late, or one due after the shortage has started', () => {
    const drafts = cashFindingDrafts(forecast({ payments: [[0, { dueDate: '2026-03-01' }], [2, { dueDate: '2026-03-25' }]] }));
    // Ads until the end of the lowest week: 3 x 400 = 1,200 planned. 700 of it is 58.33%, so 59%.
    expect(drafts[0]!.suggestedAction).toBe('Cut ad spend by 59% until 28 Mar: EGP 700.00 of the EGP 1,200.00 planned. Fewer ads usually mean fewer sales, so cut the campaigns below break-even first.');
    expect(drafts[0]!.decision).toMatchObject({ action: 'CUT', change: { from: 1200, to: 500, unit: 'CURRENCY', currency: 'EGP' } });
  });

  it('never suggests cutting more ads than are planned', () => {
    const [draft] = cashFindingDrafts(forecast({ ads: 100 }));
    expect(draft!.suggestedAction).toMatch(/^Cut ad spend by 100% until 28 Mar: EGP 300\.00 of the EGP 300\.00 planned\. That leaves EGP 400\.00 to find\./);
    expect(cashFindingDrafts(forecast({ ads: 0 }))[0]!.suggestedAction).toBe('Find EGP 700.00 by 28 Mar, or move a cost past it.');
  });

  it('is MEDIUM below the merchant’s own level, and says that level', () => {
    const [draft] = cashFindingDrafts(forecast({ state: 'BELOW_LEVEL', closings: [900, 700, 750, 900], level: 800, shortBy: 100, payments: [[1, {}]], courier: false }));
    expect(draft).toMatchObject({ severity: 'MEDIUM', evidence: { lowCashLevel: 800, shortBy: 100 }, limitations: [{ code: 'SALES_ASSUMED' }] });
    expect(draft!.suggestedAction).toBe('Ask Nile to take the EGP 500.00 due 17 Mar after 28 Mar. That covers the shortage.');
  });

  it('speaks when a later week is unknown, from the known weeks only', () => {
    // Below a level of 800: 700, then unknown. An unknown balance is not a short week, so the payment moves past 14 March, the end of the only one.
    const [draft] = cashFindingDrafts(forecast({ state: 'BELOW_LEVEL', closings: [700, null, null, null], week: '2026-03-10', level: 800, shortBy: 100, payments: [[0, { dueDate: '2026-03-12' }]] }));
    expect(draft!.suggestedAction).toBe('Ask Nile to take the EGP 500.00 due 12 Mar after 14 Mar. That covers the shortage in the weeks that are known.');
    expect(draft!.limitations).toEqual([{ code: 'LATER_WEEKS_UNKNOWN', message: 'Weeks from 15 Mar on are not known, so cash can be short for longer, or by more.' }]);
    expect(draft!.decision!.moneyAtStake).toMatchObject({ expected: 100, horizonDays: 4 });
    expect(draft!.decision!.moneyAtStake!.basis).toMatch(/^The lowest balance that is known, EGP 700\.00 in the week of 10 Mar/);
    // Below zero: -300 then -700, then unknown. Ads until 21 March: 2 x 400 = 800 planned, 700 of it is 87.5%, so 88%.
    const [zero] = cashFindingDrafts(forecast({ closings: [-300, -700, null, null], week: '2026-03-10' }));
    expect(zero).toMatchObject({ severity: 'HIGH', evidence: { shortBy: 700, lowestWeek: '2026-03-15' } });
    expect(zero!.suggestedAction).toMatch(/^Cut ad spend by 88% until 21 Mar: EGP 700\.00 of the EGP 800\.00 planned\./);
  });

  it('stays silent when cash is fine, not known, too far ahead, or read from an old balance', () => {
    expect(cashFindingDrafts(forecast({ state: 'OK' }))).toEqual([]);
    expect(cashFindingDrafts(forecast({ state: 'UNKNOWN' }))).toEqual([]);
    expect(cashFindingDrafts(forecast({ week: '2026-05-10' }))).toEqual([]);
    expect(cashFindingDrafts(forecast({ age: 15 }))).toEqual([]);
    expect(cashFindingDrafts(forecast({ age: 14 }))).toHaveLength(1);
  });

  it('is registered under Money, and reads no order for a store without a balance', async () => {
    expect(findingRegistry.describe('cash_runs_low')).toMatchObject({ area: 'MONEY' });
    const read = vi.fn().mockResolvedValue(forecast());
    expect(await createCashFindingSource({ read }, { current: async () => null }, on)('s1', new Date())).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    expect(await createCashFindingSource({ read }, { current: async () => ({ amount: 5, asOfDate: TODAY, currency: 'EGP' }) }, on)('s1', new Date())).toHaveLength(1);
    expect(read).toHaveBeenCalledWith('s1', { weeks: 13, includeSuggested: false, adSpendChangePercent: 0 });
    // Hidden: nothing is read and nothing is said, so the daily run closes what was open. A flag that cannot be read closes nothing.
    read.mockClear();
    const balance = { current: async () => ({ amount: 5, asOfDate: TODAY, currency: 'EGP' }) };
    expect(await createCashFindingSource({ read }, balance, { isEnabledOrThrow: async () => false })('s1', new Date())).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    await expect(createCashFindingSource({ read }, balance, { isEnabledOrThrow: async () => { throw new Error('no database'); } })('s1', new Date())).rejects.toThrow('no database');
  });
});
