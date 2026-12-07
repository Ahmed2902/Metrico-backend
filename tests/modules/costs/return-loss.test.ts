import { describe, expect, it } from 'vitest';

import { resolveReturnLoss, type ReturnLossEntry } from '../../../src/modules/costs/return-loss.js';
import { FXT_REV_003 } from '../../fixtures/return-loss.js';

describe('FXT-REV-003 return-loss cases are produced by the engine (REV-19, REV-20, REV-21)', () => {
  it('has every case engine-tested in both courier modes', () => {
    expect(FXT_REV_003.length).toBeGreaterThan(0);
    expect(FXT_REV_003.every((f) => f.status === 'ENGINE_TESTED')).toBe(true);
    expect(new Set(FXT_REV_003.map((f) => f.courierMode))).toEqual(new Set(['NO_COURIER', 'BOSTA']));
  });

  it.each(FXT_REV_003.map((f) => [f.fixtureId, f] as const))('%s', (_id, fixture) => {
    const facts = fixture.facts as {
      unitCost: number;
      quantity: number;
      currency: string;
      condition: 'RECOVERABLE' | 'LOST' | 'UNINSPECTED';
      restocked?: boolean;
      packagingConfigured?: number | null;
      costs?: ReturnLossEntry[];
    };
    const result = resolveReturnLoss({
      unitCost: facts.unitCost,
      quantity: facts.quantity,
      currency: facts.currency,
      condition: facts.condition,
      restocked: facts.restocked,
      packagingConfigured: facts.packagingConfigured,
      costs: facts.costs ?? [],
    });
    expect(result).toMatchObject(fixture.expected);
  });
});

describe('return loss rules not covered by the fixtures', () => {
  const base = { unitCost: 300, quantity: 2, currency: 'EGP', condition: 'RECOVERABLE' as const };
  const cost = (over: Partial<ReturnLossEntry> = {}): ReturnLossEntry => ({ component: 'RETURN_SHIPPING', amount: 40, currency: 'EGP', evidenced: true, confirmed: true, ...over });

  it('a recoverable return that Shopify has not restocked keeps its COGS (REV-14)', () => {
    const r = resolveReturnLoss({ ...base, restocked: false, costs: [] });
    expect(r).toMatchObject({ productCostTreatment: 'AWAITING_RESTOCK', productCostInCogs: 600, productCostCountedTimes: 1 });
  });

  it('the product cost is Unknown, not zero, when the unit cost is unknown', () => {
    const r = resolveReturnLoss({ ...base, unitCost: null, condition: 'LOST', costs: [] });
    expect(r.productCostInCogs).toBeNull();
  });

  it('an inspected return with no cost records says none were recorded rather than inventing a loss', () => {
    const r = resolveReturnLoss({ ...base, restocked: true, costs: [] });
    expect(r.returnLoss).toMatchObject({ status: 'NONE_RECORDED', total: 0 });
  });

  it('an allocation that does not add up to the charge is ignored and warned about', () => {
    const r = resolveReturnLoss({ ...base, restocked: true, costs: [cost({ allocation: { a: 10, b: 10 } })] });
    expect(r.productLineAllocation).toBeNull();
    expect(r.warnings).toEqual(['ALLOCATION_MISMATCH:RETURN_SHIPPING']);
  });

  it('a charge attached to two shipments does not pick one', () => {
    const r = resolveReturnLoss({ ...base, restocked: true, costs: [cost({ attachedTo: 'S1', eventId: 'a' }), cost({ attachedTo: 'S2', eventId: 'b' })] });
    expect(r.attachedTo).toBeNull();
    expect(r.returnLoss.total).toBe(80);
  });

  it('the product cost is never inside return loss, so a lost product is counted once', () => {
    const r = resolveReturnLoss({ ...base, condition: 'LOST', restocked: false, costs: [cost()] });
    expect(r.productCostInReturnLoss).toBe(0);
    expect(r.productCostInCogs).toBe(600);
    expect(r.returnLoss.total).toBe(40);
  });
});
