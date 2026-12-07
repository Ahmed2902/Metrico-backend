import { describe, expect, it } from 'vitest';

import {
  addMonths,
  allocateEvenly,
  daysInMonth,
  fixedActiveInMonth,
  monthsBetween,
  spreadCharges,
  type Charge,
} from '../../../src/modules/costs/operating-costs.js';

const fixed = (over: Partial<Charge> = {}): Charge => ({ kind: 'FIXED', id: 'f1', name: 'Rent', category: 'OPERATIONS', when: '2026-03', amount: 10000, ...over });
const oneOff = (over: Partial<Charge> = {}): Charge => ({ kind: 'ONE_OFF', id: 'o1', name: 'Photoshoot', category: 'MARKETING', when: '2026-03-15', amount: 500, ...over });
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe('operating cost allocation (AHM-182)', () => {
  it('allocates in whole minor units so the days add up exactly', () => {
    for (const [total, days] of [[1_000_000, 31], [1, 31], [100_000, 28], [999_999, 30], [-1000, 7], [0, 31]] as const) {
      const parts = allocateEvenly(total, days);
      expect(parts).toHaveLength(days);
      expect(sum(parts)).toBe(total);
      expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
    }
  });

  it('a month of daily allocations sums exactly to the monthly amount (awkward amount, 31 days)', () => {
    const r = spreadCharges([fixed({ amount: 10000.01 })], '2026-03-01', '2026-03-31', 'EGP');
    expect(r.days).toHaveLength(31);
    expect(Math.round(sum(r.days.map((d) => d.fixed)) * 100)).toBe(1_000_001);
    expect(r.totals.fixed).toBe(10000.01);
  });

  it('every month length sums exactly, including February in a leap year', () => {
    for (const month of ['2026-02', '2028-02', '2026-04', '2026-12']) {
      const n = daysInMonth(month);
      const r = spreadCharges([fixed({ when: month, amount: 7777.77 })], `${month}-01`, `${month}-${String(n).padStart(2, '0')}`, 'EGP');
      expect(r.days).toHaveLength(n);
      expect(r.totals.fixed).toBe(7777.77);
    }
    expect(daysInMonth('2028-02')).toBe(29);
  });

  it('a range inside a month shows only those days of the monthly cost', () => {
    const r = spreadCharges([fixed({ amount: 3100 })], '2026-03-10', '2026-03-12', 'EGP');
    expect(r.totals.fixed).toBe(300);
    expect(r.days.map((d) => d.fixed)).toEqual([100, 100, 100]);
  });

  it('a range across months picks up each month at its own amount', () => {
    const r = spreadCharges([fixed({ when: '2026-02', amount: 2800 }), fixed({ when: '2026-03', amount: 3100 })], '2026-02-28', '2026-03-01', 'EGP');
    expect(r.days.map((d) => d.fixed)).toEqual([100, 100]);
    expect(r.items).toEqual([expect.objectContaining({ id: 'f1', amount: 200 })]);
  });

  it('a one-off lands on its date only, and outside the range it is not counted', () => {
    const inside = spreadCharges([oneOff()], '2026-03-14', '2026-03-16', 'EGP');
    expect(inside.days.map((d) => d.oneOff)).toEqual([0, 500, 0]);
    expect(inside.totals.oneOff).toBe(500);
    expect(spreadCharges([oneOff()], '2026-03-01', '2026-03-10', 'EGP').totals.oneOff).toBe(0);
  });

  it('flags a charge with no FX rate and leaves it out of the totals instead of adding zero', () => {
    const r = spreadCharges([fixed(), oneOff({ amount: null, unavailableReason: 'NO_FX_RATE:USD->EGP' })], '2026-03-01', '2026-03-31', 'EGP');
    expect(r.complete).toBe(false);
    expect(r.unavailable).toEqual([{ kind: 'ONE_OFF', id: 'o1', name: 'Photoshoot', when: '2026-03-15', reason: 'NO_FX_RATE:USD->EGP' }]);
    expect(r.totals).toMatchObject({ fixed: 10000, oneOff: 0, total: 10000 });
  });

  it('respects the currency minor unit (no fractions for a zero-decimal currency)', () => {
    const r = spreadCharges([fixed({ amount: 1000 })], '2026-03-01', '2026-03-31', 'JPY');
    expect(r.days.every((d) => Number.isInteger(d.fixed))).toBe(true);
    expect(r.totals.fixed).toBe(1000);
  });

  describe('months', () => {
    it('an end month stops charging later months and leaves earlier ones', () => {
      const row = { startMonth: '2026-01', endMonth: '2026-03' };
      expect([ '2025-12', '2026-01', '2026-03', '2026-04'].map((m) => fixedActiveInMonth(row, m))).toEqual([false, true, true, false]);
      expect(fixedActiveInMonth({ startMonth: '2026-01', endMonth: null }, '2030-01')).toBe(true);
    });
    it('walks months across a year end', () => {
      expect(monthsBetween('2025-11-20', '2026-02-03')).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
      expect(addMonths('2026-01', -1)).toBe('2025-12');
    });
  });
});
