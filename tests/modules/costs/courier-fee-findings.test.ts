import { describe, expect, it } from 'vitest';

import { courierFeeFindingDrafts, COURIER_FEE_MIN_FLAGS, COURIER_FEE_MIN_TOTAL } from '../../../src/modules/costs/courier-fee-findings.js';

const flag = (difference: number, currencyCode = 'EGP', type: 'DELIVERY_FEE_ABOVE_RATE' | 'DUPLICATE_RETURN_CHARGE' = 'DELIVERY_FEE_ABOVE_RATE') => ({ type, difference, currencyCode });
const input = (flags: ReturnType<typeof flag>[]) => ({ range: { from: '2026-11-11', to: '2026-12-10' }, currency: 'EGP', flags });

describe('courier overcharge finding (AHM-275)', () => {
  it('raises one store finding with the month total when it is above the threshold', () => {
    const drafts = courierFeeFindingDrafts(input([flag(30), flag(25), flag(40, 'EGP', 'DUPLICATE_RETURN_CHARGE')]));
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ ruleId: 'courier_fee_overcharge', entityType: 'STORE', category: 'COMMERCE_HEALTH' });
    expect(drafts[0]!.title).toContain('95 EGP');
    expect(drafts[0]!.summary).toContain('more than once');
    expect(drafts[0]!.evidence).toMatchObject({ overcharged: 95, flaggedCharges: 3 });
  });
  it('raises nothing below the total threshold, with too few charges, or in another currency', () => {
    expect(courierFeeFindingDrafts(input([flag(10), flag(10), flag(10)]))).toEqual([]);
    expect(courierFeeFindingDrafts(input([flag(500), flag(500)]))).toEqual([]);
    expect(courierFeeFindingDrafts(input([flag(100, 'USD'), flag(100, 'USD'), flag(100, 'USD')]))).toEqual([]);
    expect(COURIER_FEE_MIN_FLAGS).toBe(3);
    expect(COURIER_FEE_MIN_TOTAL).toBe(50);
  });
  it('is high severity for a large month', () => {
    expect(courierFeeFindingDrafts(input([flag(200), flag(200), flag(200)]))[0]!.severity).toBe('HIGH');
  });
});
