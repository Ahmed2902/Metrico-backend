import { describe, expect, it } from 'vitest';

import { resolveOrderCosts } from '../../../src/modules/costs/cost-resolver.js';
import { FXT_CST_001 } from '../../fixtures/cost-inventory.js';

type FixtureLine = { sku: string; quantity: number; unitCost: number | null };

describe('FXT-CST-001 cost cases are produced by the resolver (REV-15)', () => {
  const cases = FXT_CST_001.filter((f) => f.status === 'ENGINE_TESTED');

  it('has the two cost cases engine-tested', () => {
    expect(cases.map((c) => c.caseKey).sort()).toEqual(['all-costs-known', 'missing-cost-is-unknown-with-coverage']);
  });

  it.each(cases.map((c) => [c.caseKey, c] as const))('%s', (_key, fixture) => {
    const lines = fixture.facts.lines as FixtureLine[];
    const result = resolveOrderCosts({
      orderDate: new Date('2026-03-01T00:00:00Z'),
      currency: 'EGP',
      lines: lines.map((l) => ({ lineId: l.sku, variantId: l.sku, productId: null, collectionIds: [], quantity: l.quantity, revenue: null })),
      shopifyCosts: lines
        .filter((l) => l.unitCost !== null)
        .map((l) => ({ id: l.sku, variantId: l.sku, amount: l.unitCost!, currency: 'EGP', effectiveFrom: new Date('2026-01-01T00:00:00Z'), effectiveUntil: null })),
      overrides: [],
      items: [],
    });
    expect(result.totals.cogs).toEqual((fixture.expected as { cogs: unknown }).cogs);
  });
});
