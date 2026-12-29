import { describe, expect, it } from 'vitest';

import { matchRule } from '../../../src/modules/audit/audit.catalogue.js';

describe('audit rules for expenses (AHM-324)', () => {
  it.each([
    ['POST', '/costs/expenses'],
    ['PATCH', '/costs/expenses/e1'],
    ['DELETE', '/costs/expenses/e1'],
    ['POST', '/costs/expenses/e1/changes'],
    ['POST', '/costs/expenses/e1/end'],
    ['PUT', '/costs/expenses/e1/payments/2026-01-01'],
    ['POST', '/costs/expenses/e1/payments/2026-01-01/paid'],
    ['POST', '/costs/expense-groups'],
    ['PATCH', '/costs/expense-groups/g1'],
    ['POST', '/costs/expense-departments'],
    ['PATCH', '/costs/expense-departments/d1'],
    ['POST', '/costs/fixed/k1/payment-day'],
  ])('%s %s writes an entry without a name, amount, date or note', (method, path) => {
    const match = matchRule(method, path)!;
    expect(match.rule.action).toBe('cost.expense_changed');
    expect(match.rule.pick).toBeUndefined();
    expect(match.rule.summary({ groups: match.groups, body: { name: 'Sara salary', amount: 98765, notes: 'private', paidTo: 'Sara', paidDate: '2026-02-03' } })).not.toMatch(/98765|private|Sara|2026/);
  });
  it.each([['POST', '/costs/stock-losses'], ['DELETE', '/costs/stock-losses/l1']])('%s %s writes an entry without a cost, date or note', (method, path) => {
    const match = matchRule(method, path)!;
    expect(match.rule.action).toBe('cost.stock_loss_changed');
    expect(match.rule.pick).toBeUndefined();
    expect(match.rule.summary({ groups: match.groups, body: { unitCost: 98765, notes: 'private', date: '2026-02-03' } })).not.toMatch(/98765|private|2026/);
  });
  it('the preview saves nothing and writes no entry', () => {
    expect(matchRule('POST', '/costs/expenses/preview')).toBeNull();
  });
});
