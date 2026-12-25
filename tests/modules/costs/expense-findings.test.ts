import { describe, expect, it, vi } from 'vitest';

import { expensePaymentDrafts } from '../../../src/modules/costs/expense-findings.js';
import { createExpenseFindingSource } from '../../../src/modules/costs/expense-findings.source.js';
import { findingRegistry } from '../../../src/modules/intelligence/index.js';

const now = new Date('2026-03-10T10:00:00Z');
describe('expense_payment_late', () => {
  it('one finding for the store, with the sum and the oldest day, and no expense by name', () => {
    const [draft, ...more] = expensePaymentDrafts([{ date: '2026-03-01', amount: 5000 }, { date: '2026-02-28', amount: 250.5 }], 'EGP', '2026-03-10');
    expect(more).toEqual([]);
    expect(draft).toMatchObject({ ruleId: 'expense_payment_late', summary: '2 payments are past their day and not marked paid: EGP 5,250.50. The oldest was due on 28 Feb.', decision: { moneyAtStake: { expected: 5250.5, state: 'KNOWN' } }, evidence: { paymentsLate: 2, lateSince: '2026-02-28' } });
    expect(findingRegistry.describe('expense_payment_late')).toMatchObject({ area: 'MONEY' });
  });
  it('an amount that cannot be converted is said, never 0', () => {
    expect(expensePaymentDrafts([{ date: '2026-03-01', amount: null }], 'EGP', '2026-03-10')[0]).toMatchObject({ summary: 'One payment is past its day and not marked paid: the amount is not known. It was due on 1 Mar.', decision: { moneyAtStake: null } });
    expect(expensePaymentDrafts([{ date: '2026-03-01', amount: null }, { date: '2026-03-02', amount: 7 }], 'EGP', '2026-03-10')[0]).toMatchObject({ decision: { moneyAtStake: { expected: 7, state: 'PARTIAL' } }, limitations: [{ code: 'AMOUNT_NOT_CONVERTED' }] });
  });
  it('nothing without a late payment or while expenses are off, and a failed read throws', async () => {
    const source = (late: unknown) => createExpenseFindingSource({ late: late as never })('s1', now);
    expect(await source(vi.fn().mockResolvedValue(null))).toEqual([]);
    expect(await source(vi.fn().mockResolvedValue({ currency: 'EGP', today: '2026-03-10', payments: [] }))).toEqual([]);
    await expect(source(vi.fn().mockRejectedValue(new Error('down')))).rejects.toThrow('down');
  });
});
