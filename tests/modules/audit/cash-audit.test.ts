import { describe, expect, it } from 'vitest';

import { matchRule } from '../../../src/modules/audit/audit.catalogue.js';

describe('audit rules for the cash forecast', () => {
  it.each([
    ['PUT', '/business-performance/cash-settings'],
    ['POST', '/business-performance/cash-balances'],
  ])('%s %s writes an entry without any amount, date or note', (method, path) => {
    const match = matchRule(method, path)!;
    expect(match.rule.action).toBe('cost.cash_changed');
    expect(match.rule.pick).toBeUndefined();
    expect(match.rule.summary({ groups: {}, body: { amount: 98765, note: 'private', lowCashLevel: 98765, asOfDate: '2026-03-01' } })).not.toMatch(/98765|private|2026/);
  });
});
