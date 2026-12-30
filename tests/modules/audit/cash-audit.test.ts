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

describe('audit wording a merchant reads', () => {
  const said = (method: string, path: string, body = {}) => {
    const match = matchRule(method, path)!;
    return match.rule.summary({ groups: match.groups, body });
  };

  it('has no codes in it', () => {
    expect(said('PUT', '/costs/shipping/setting', { source: 'MERCHANT_RULE' })).toBe('Set shipping cost to your own shipping rates');
    expect(said('PUT', '/costs/shipping/setting', { source: 'SOMETHING' })).toBe('Changed where the shipping cost comes from');
    expect(said('POST', '/business-performance/profit-and-loss/closing', { month: '2026-11' })).toBe('Closed November 2026');
    expect(said('POST', '/business-performance/profit-and-loss/closing/reopen', { month: '2026-11' })).toBe('Opened November 2026 again');
    expect(said('POST', '/business-performance/profit-and-loss/closing', { month: '2026-13' })).toBe('Closed a month');
    expect(said('PUT', '/business-brain/ad_policy')).toBe('Changed the ad policy in the Business Brain');
  });
});
