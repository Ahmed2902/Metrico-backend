import { describe, expect, it } from 'vitest';

import type { DiscountGroup } from '../../../src/modules/business-performance/discount-economics.repository.js';
import { discountFindingDrafts, type DiscountFindingInput } from '../../../src/modules/business-performance/discount-findings.js';
import { createDiscountFindingSource } from '../../../src/modules/business-performance/discount-findings.source.js';
import { buildDefaultFindingRegistry } from '../../../src/modules/intelligence/findings/default-registry.js';
import { isMoneyFinding } from '../../../src/modules/stores/index.js';

const group = (over: Partial<DiscountGroup> = {}): DiscountGroup => ({ code: 'WELCOME25', productId: 'p1', productName: 'Linen shirt', orders: 20, units: 20, revenue: 3000, cogs: 2600, discount: 1000, knownLines: 20, unknownLines: 0, unreadableLines: 0, ...over });
const input = (groups: DiscountGroup[], over: Partial<DiscountFindingInput> = {}): DiscountFindingInput => ({
  currency: 'EGP', range: { from: '2026-11-11', to: '2026-12-08' }, days: 28, variableRatio: { ratio: 0.15, known: true }, adCostPerOrder: 80, groups, ...over,
});

describe('margin_discount_below_break_even', () => {
  it('flags a code that loses money on every sale, with the loss, the orders and the deepest discount that works', () => {
    // 3000 × (1 − 0.15) − 2600 = −50 over 20 orders. Without a discount the units would have brought 4000, so the code gave away 25%.
    const [draft] = discountFindingDrafts(input([group()]));
    expect(draft).toMatchObject({ ruleId: 'margin_discount_below_break_even', severity: 'HIGH', entityName: 'Linen shirt', title: 'WELCOME25 loses money on Linen shirt' });
    expect(draft!.summary).toContain('loses 3 EGP after product cost, shipping, fees and returns, before any ad spend');
    expect(draft!.summary).toContain('20 orders in 28 days');
    expect(draft!.suggestedAction).toBe('Lower WELCOME25 on Linen shirt from 25% to at most 23%, the deepest discount that keeps each order above zero.');
    expect(draft!.decision).toMatchObject({
      action: 'HOLD',
      target: { type: 'PRODUCT', id: 'p1', name: 'Linen shirt' },
      change: { metric: 'WELCOME25 discount', from: 0.25, to: 0.23, unit: 'RATIO' },
      moneyAtStake: { state: 'KNOWN', low: 13, expected: 13, high: 13, currency: 'EGP', horizonDays: 7 },
    });
    expect(draft!.evidence).toMatchObject({ orders: 20, netRevenue: 3000, cost: 2600, discounts: 1000, discountRate: 0.25 });
  });

  it('flags a code that leaves less than the store spends on ads per order, and says the ad cost is blended', () => {
    // 4000 × 0.85 − 2400 = 1000, 50 an order, against 80 an order in ads. Shortfall 30 × 20 orders = 600 over 28 days = 150 a week.
    const [draft] = discountFindingDrafts(input([group({ revenue: 4000, cogs: 2400, discount: 1000 })]));
    expect(draft).toMatchObject({ severity: 'MEDIUM', title: 'WELCOME25 leaves less than ads cost on Linen shirt' });
    expect(draft!.decision!.moneyAtStake).toMatchObject({ expected: 150, state: 'KNOWN' });
    expect(draft!.decision!.change).toMatchObject({ from: 0.2, to: 0.05 });
    expect(draft!.evidence).toMatchObject({ contributionPerOrder: 50, adCostPerOrder: 80 });
    expect(draft!.limitations.map((l) => l.code)).toEqual(['AD_COST_IS_BLENDED']);
  });

  it('says to stop the code when no discount level keeps the sale above the line', () => {
    const [draft] = discountFindingDrafts(input([group({ revenue: 3000, cogs: 3500, discount: 500 })], { variableRatio: { ratio: 0, known: true } }));
    expect(draft!.suggestedAction).toContain('Stop offering WELCOME25 on Linen shirt');
    expect(draft!.decision!.change).toMatchObject({ from: 0.14, to: 0 });
  });

  it('is silent for a code that earns more than ads cost, or when ad cost is not known', () => {
    const healthy = group({ revenue: 4000, cogs: 1500, discount: 400 });
    expect(discountFindingDrafts(input([healthy]))).toEqual([]);
    const thin = group({ revenue: 4000, cogs: 2400, discount: 1000 });
    expect(discountFindingDrafts(input([thin], { adCostPerOrder: null }))).toEqual([]);
  });

  it('never judges a code on products whose cost is unknown: it asks for the costs instead', () => {
    const drafts = discountFindingDrafts(input([group({ knownLines: 0, unknownLines: 20, revenue: 0, units: 0, cogs: 0, discount: 0 }), group({ productId: 'p2', productName: 'Wool scarf', knownLines: 3, unknownLines: 17, revenue: 900, cogs: 400, discount: 100 })]));
    expect(drafts.map((d) => d.ruleId)).toEqual(['margin_discount_costs_unknown']);
    expect(drafts[0]).toMatchObject({ title: 'WELCOME25 cannot be checked until product costs are filled in', decision: { action: 'FILL_COSTS', moneyAtStake: { state: 'UNKNOWN', low: null }, blockedBy: [{ code: 'PRODUCT_COST_MISSING' }] } });
    expect(drafts[0]!.summary).toContain('used on 40 orders');
    expect(drafts[0]!.summary).toContain('2 products, including Linen shirt, Wool scarf');
  });

  it('still raises a loss before shipping and fees when those are unknown, but marks it partial and lower in confidence', () => {
    const [draft] = discountFindingDrafts(input([group({ revenue: 3000, cogs: 3200, discount: 500 })], { variableRatio: { ratio: null, known: false } }));
    expect(draft!.decision!.moneyAtStake.state).toBe('PARTIAL');
    expect(draft!.limitations.map((l) => l.code)).toContain('DISCOUNT_BEFORE_SHIPPING_FEES');
    expect(draft!.confidenceScore).toBeLessThan(0.7);
    // The comparison with ads needs the real cost share, so it is not made.
    expect(discountFindingDrafts(input([group({ revenue: 4000, cogs: 2400, discount: 1000 })], { variableRatio: { ratio: null, known: false } }))).toEqual([]);
  });

  it('raises at most five, the costliest first', () => {
    const many = Array.from({ length: 8 }, (_, i) => group({ code: `CODE${i}`, productId: `p${i}`, cogs: 3000 + i * 100 }));
    const drafts = discountFindingDrafts(input(many));
    expect(drafts).toHaveLength(5);
    expect(drafts[0]!.title).toContain('CODE7');
  });

  it('gives two codes on the same product two findings', () => {
    const drafts = discountFindingDrafts(input([group({ code: 'A' }), group({ code: 'B' })]));
    expect(new Set(drafts.map((d) => d.externalEntityId)).size).toBe(2);
  });

  it('becomes a registered finding that a Viewer does not get', () => {
    const [draft] = discountFindingDrafts(input([group()]));
    const finding = buildDefaultFindingRegistry().toFinding(draft!, { storeId: '11111111-1111-4111-8111-111111111111', now: new Date('2026-12-09T03:00:00Z'), courierMode: 'none' })!;
    expect(finding).toMatchObject({ ruleId: 'margin_discount_below_break_even', area: 'MONEY', decision: { action: 'HOLD' } });
    expect(isMoneyFinding(finding)).toBe(true);
    const note = buildDefaultFindingRegistry().toFinding(discountFindingDrafts(input([group({ knownLines: 0, unknownLines: 20 })]))[0]!, { storeId: '11111111-1111-4111-8111-111111111111', now: new Date(), courierMode: 'none' })!;
    expect(note.decision).toMatchObject({ action: 'FILL_COSTS' });
  });
});

describe('createDiscountFindingSource', () => {
  const line = (amount: number) => ({ amount, knownAmount: amount, state: 'KNOWN' });
  const statement = () => ({
    currency: 'EGP', range: { from: '2026-11-11', to: '2026-12-08', timezone: 'Africa/Cairo' },
    total: {
      orders: 100, adSpend: line(8000),
      revenue: { netRevenue: line(50_000), shippingCharged: line(0) },
      costs: { shippingCost: line(3000), paymentFees: line(1500), returnLoss: line(2000), otherCosts: line(1000) },
    },
  });

  it('reads the Money statement and the orders that used one code, and returns the findings', async () => {
    let asked: unknown[] = [];
    const source = createDiscountFindingSource({
      money: { read: async () => statement() } as never,
      discounts: { groups: async (...args: unknown[]) => { asked = args; return [group({ revenue: 3000, cogs: 3500, discount: 500 })]; } } as never,
      stores: { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }) } as never,
    });
    const drafts = await source('store-1', new Date('2026-12-09T03:00:00Z'));
    expect(drafts.map((d) => d.ruleId)).toEqual(['margin_discount_below_break_even']);
    // 28 store-local days: 11 Nov 00:00 Cairo (UTC+2) to 8 Dec 23:59:59.999 Cairo.
    expect(asked.slice(1)).toEqual(['EGP', new Date('2026-11-10T22:00:00.000Z'), new Date('2026-12-08T21:59:59.999Z')]);
  });

  it('returns nothing when no code has enough orders', async () => {
    const source = createDiscountFindingSource({
      money: { read: async () => statement() } as never,
      discounts: { groups: async () => [] } as never,
      stores: { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }) } as never,
    });
    expect(await source('store-1', new Date())).toEqual([]);
  });
});

it('does not ask for a cost when the lines behind a code cannot be read', () => {
  expect(discountFindingDrafts(input([group({ knownLines: 5, unknownLines: 15, unreadableLines: 15 })]))).toEqual([]);
  expect(discountFindingDrafts(input([group({ knownLines: 5, unknownLines: 15, unreadableLines: 3 })])).map((d) => d.ruleId)).toEqual(['margin_discount_costs_unknown']);
});

describe('with lines that cannot be read (docs/ORDER_DISCOUNTS.md)', () => {
  // By hand: revenue is really 20,000, half of it unreadable. Costs of 3,000 are 15% of it, and 30% of the readable half.
  // A group with 1,000 of revenue and 750 of cost earns 1,000 - 150 - 750 = +100. At 30% it would seem to lose 50.
  const line = (amount: number | null, knownAmount = amount ?? 0) => ({ amount, knownAmount, state: amount === null ? ('PARTIAL' as const) : ('KNOWN' as const), coverage: null, sources: [], notes: [] });
  const source = (discountNet: boolean, dataQuality: Array<{ code: string }> = []) =>
    createDiscountFindingSource({
      money: { read: async () => ({ dataQuality, currency: 'EGP', range: { from: '2026-11-11', to: '2026-12-08', timezone: 'Africa/Cairo' }, total: { orders: 100, adSpend: line(0), revenue: { netRevenue: line(null, 10_000), shippingCharged: line(0) }, costs: { shippingCost: line(3000), paymentFees: line(0), returnLoss: line(0), otherCosts: line(0) } } }) } as never,
      discounts: { groups: async () => [group({ revenue: 1000, cogs: 750, discount: 250 })] } as never,
      stores: { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }) } as never,
      discountNet: async () => discountNet,
    })('store-1', new Date('2026-12-09T03:00:00Z'));

  it('judges no code with a ratio while the tax of some shipping is not read (docs/SALES_WITHOUT_TAX.md)', async () => {
    expect(await source(false, [{ code: 'TAX_NOT_READ' }])).toEqual([]);
  });

  it('does not say that a code loses money because of a ratio over the readable half', async () => {
    expect(await source(true)).toEqual([]);
    // Switch off: as before.
    const [before] = await source(false);
    expect(before).toMatchObject({ ruleId: 'margin_discount_below_break_even', summary: expect.stringMatching(/loses 3 EGP/) });
  });
});
