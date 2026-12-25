import { describe, expect, it } from 'vitest';

import { expense, stored, withExpenses } from './existing-costs.fixture.js';

/** "Paid out but not a cost" on the profit and loss page is money that left, on the day it left (docs/PROFIT_AND_LOSS.md). */
const context = { currency: 'EGP', today: '2026-03-20', unit: 100 };
const march = { from: '2026-03-01', to: '2026-03-20' };
const loan = (over: Parameters<typeof expense>[0] = {}) => expense({ kind: 'CASH_ONLY', amount: 5000, payDay: 10, startDate: '2026-01-01', ...over });

describe('paid out but not a cost', () => {
  const paid = async (row: ReturnType<typeof expense>, range = march) => (await withExpenses([row], '2026-03-20').cashOnly('s', range, context))!.amount;

  it('counts a payment taken as paid on its day, not one still to come', async () => {
    expect(await paid(loan())).toBe(5000);
    expect(await paid(loan({ payDay: 28 }))).toBe(0);
  });

  it('does not count a late payment nobody marked, and counts one paid late in the month it was paid', async () => {
    expect(await paid(loan({ trackPaymentsFrom: '2026-03-01' }))).toBe(0);
    const late = loan({ trackPaymentsFrom: '2026-02-01', payments: [stored('2026-02-01', { paidDate: '2026-03-03', paidAmount: 4800 })] });
    expect(await paid(late)).toBe(4800);
    expect(await paid(late, { from: '2026-02-01', to: '2026-02-28' })).toBe(0);
  });

  it('leaves costs out', async () => {
    expect(await paid(expense({ amount: 900, payDay: 5 }))).toBe(0);
  });
});
