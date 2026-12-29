import { describe, expect, it } from 'vitest';

import { matchRule } from '../../../src/modules/audit/audit.catalogue.js';

describe('audit rules for stock purchases', () => {
  const body = { status: 'ORDERED', supplierName: 'Nile Textiles', notes: 'private', paidDate: null };
  it.each([
    ['PUT', '/inventory/suppliers/terms', 'cost.supplier_terms_changed', {}],
    ['POST', '/inventory/purchases', 'cost.stock_purchase_changed', {}],
    ['PUT', '/inventory/purchases/p1', 'cost.stock_purchase_changed', { id: 'p1' }],
    ['PUT', '/inventory/purchases/p1/payments', 'cost.stock_purchase_changed', { id: 'p1' }],
    ['PUT', '/inventory/purchases/p1/costs', 'cost.stock_purchase_changed', { id: 'p1' }],
    ['POST', '/inventory/purchases/p1/status', 'cost.stock_purchase_changed', { id: 'p1' }],
    ['POST', '/inventory/purchases/p1/payments/pay1/paid', 'cost.stock_purchase_changed', { id: 'p1', paymentId: 'pay1' }],
  ])('%s %s writes an entry without the supplier, prices or notes', (method, path, action, groups) => {
    const match = matchRule(method, path)!;
    expect(match.rule.action).toBe(action);
    expect(match.groups).toEqual(groups);
    expect((match.rule.pick ?? []).filter((field) => field !== 'status')).toEqual([]);
    expect(match.rule.summary({ groups: match.groups, body })).not.toMatch(/Nile|private/);
  });
});
