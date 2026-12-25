import { describe, expect, it } from 'vitest';

import { productContribution, rollUpBreakEven, variableCostRatio, type ProductEconomics } from '../../../src/modules/business-performance/break-even.js';
import type { Line, Statement, ValueState } from '../../../src/modules/business-performance/money-statement.js';

const line = (amount: number | null, state: ValueState = amount === null ? 'UNKNOWN' : 'KNOWN', knownAmount = amount ?? 0): Line => ({ amount, knownAmount, state, coverage: null, sources: [], notes: [] });

function statement(o: { orders?: number; netRevenue?: number; shippingCharged?: number; shippingCost?: Line; paymentFees?: Line; returnLoss?: Line; otherCosts?: Line } = {}): Statement {
  return {
    orders: o.orders ?? 100,
    revenue: { grossSales: line(0), discounts: line(0), refunds: line(0), netRevenue: line(o.netRevenue ?? 10_000), shippingCharged: line(o.shippingCharged ?? 500) },
    costs: {
      cogs: { ...line(6_200), components: { unit: line(6_200), custom: line(0) } },
      shippingCost: o.shippingCost ?? line(800),
      paymentFees: { ...(o.paymentFees ?? line(300)), components: { actual: line(0), estimated: line(0) } },
      returnLoss: { ...(o.returnLoss ?? line(400)), pendingAmount: 0 },
      otherCosts: { ...(o.otherCosts ?? line(100)), byCategory: {} },
    },
  } as unknown as Statement;
}

const economics = (productId: string, revenue: number, cogs: number, extra: Partial<ProductEconomics> = {}): ProductEconomics => ({ productId, lines: 10, knownLines: 10, revenue, cogs, weightRevenue: revenue, ...extra });

describe('variableCostRatio (AHM-249)', () => {
  it('is the other variable costs net of shipping charged, per 1 of product revenue', () => {
    const v = variableCostRatio(statement());
    // (800 shipping + 300 fees + 400 returns + 100 other - 500 shipping charged) / 10,000 = 1,100 / 10,000
    expect(v).toMatchObject({ ratio: 0.11, state: 'KNOWN', orders: 100, netRevenue: 10_000, averageOrderRevenue: 100 });
    expect(v.missing).toEqual([]);
  });

  it('is Unknown with no revenue', () => {
    expect(variableCostRatio(statement({ orders: 0, netRevenue: 0 }))).toMatchObject({ ratio: null, state: 'UNKNOWN' });
  });

  it('is PARTIAL and says which line, when a cost line is only partly known', () => {
    const v = variableCostRatio(statement({ paymentFees: line(null, 'PARTIAL', 200) }));
    expect(v.state).toBe('PARTIAL');
    expect(v.missing[0]).toMatchObject({ code: 'VARIABLE_COSTS_MISSING' });
    expect(v.missing[0]!.message).toContain('payment fees');
    // Uses what is known, never zero for the missing part.
    expect(v.ratio).toBeCloseTo((800 + 200 + 400 + 100 - 500) / 10_000, 4);
  });

  it('is Unknown when every cost line is unknown', () => {
    const v = variableCostRatio(statement({ shippingCost: line(null), paymentFees: line(null), returnLoss: line(null), otherCosts: line(null) }));
    expect(v).toMatchObject({ ratio: null, state: 'UNKNOWN' });
  });

  it('is PARTIAL with few orders', () => {
    const v = variableCostRatio(statement({ orders: 8 }));
    expect(v.state).toBe('PARTIAL');
    expect(v.missing.map((m) => m.code)).toContain('FEW_ORDERS');
  });
});

describe('productContribution', () => {
  const variable = { ratio: 0.1, state: 'KNOWN' as const };

  it('is gross margin minus the other variable costs', () => {
    expect(productContribution(economics('a', 6_000, 3_000), variable)).toMatchObject({ grossRatio: 0.5, contributionRatio: 0.4, state: 'KNOWN', weight: 6_000 });
  });

  it('is PARTIAL when some lines lack a cost, and Unknown when none have one', () => {
    expect(productContribution(economics('a', 3_000, 1_500, { lines: 10, knownLines: 5 }), variable).state).toBe('PARTIAL');
    const none = productContribution(economics('a', 0, 0, { lines: 4, knownLines: 0, weightRevenue: 900 }), variable);
    expect(none).toMatchObject({ grossRatio: null, contributionRatio: null, state: 'UNKNOWN', unknownLines: 4 });
  });

  it('is Unknown when the store ratio is unknown', () => {
    expect(productContribution(economics('a', 100, 50), { ratio: null, state: 'UNKNOWN' }).contributionRatio).toBeNull();
  });
});

describe('rollUpBreakEven', () => {
  const stmt = statement();
  const variable = variableCostRatio(stmt);
  const p1 = productContribution(economics('p1', 6_000, 3_000), variable);
  const p2 = productContribution(economics('p2', 4_000, 3_200), variable);

  it('equals 1 over the statement contribution ratio when every product is linked', () => {
    // Statement contribution before ads: 10,000 - 6,200 + 500 - 800 - 300 - 400 - 100 = 2,700 → 27% of 10,000.
    const result = rollUpBreakEven({ products: [p1, p2], mappedProductCount: 2, spend: { covered: 1_000, total: 1_000 }, variable });
    expect(result.marginRatio).toBeCloseTo(0.27, 4);
    expect(result.roas).toBeCloseTo(1 / 0.27, 1);
    expect(result).toMatchObject({ state: 'KNOWN', coveredSpendShare: 1, neverBreaksEven: false, productsUsed: 2 });
    expect(result.cpa).toBeCloseTo(100 * 0.27, 1);
    expect(result.missing).toEqual([]);
  });

  it('weights by revenue, so the bigger product counts more', () => {
    const onlyP1 = rollUpBreakEven({ products: [p1], mappedProductCount: 1, spend: { covered: 10, total: 10 }, variable });
    const onlyP2 = rollUpBreakEven({ products: [p2], mappedProductCount: 1, spend: { covered: 10, total: 10 }, variable });
    expect(onlyP1.marginRatio).toBeCloseTo(0.39, 4);
    expect(onlyP2.marginRatio).toBeCloseTo(0.09, 4);
    expect(onlyP1.roas!).toBeLessThan(onlyP2.roas!);
  });

  it('is Unknown, not zero, with no linked product', () => {
    const result = rollUpBreakEven({ products: [], mappedProductCount: 0, spend: { covered: 0, total: 500 }, variable });
    expect(result).toMatchObject({ roas: null, cpa: null, marginRatio: null, state: 'UNKNOWN' });
    expect(result.missing[0]!.code).toBe('NO_MAPPED_PRODUCTS');
  });

  it('is Unknown with the missing cost named when the only linked product has no cost', () => {
    const noCost = productContribution(economics('p3', 0, 0, { lines: 6, knownLines: 0, weightRevenue: 1_200 }), variable);
    const result = rollUpBreakEven({ products: [noCost], mappedProductCount: 1, spend: { covered: 100, total: 100 }, variable });
    expect(result).toMatchObject({ roas: null, marginRatio: null, state: 'UNKNOWN' });
    expect(result.missing.map((m) => m.code)).toContain('PRODUCT_COST_MISSING');
  });

  it('is PARTIAL when one of two linked products has no cost, and still gives a number from the other', () => {
    const noCost = productContribution(economics('p3', 0, 0, { lines: 6, knownLines: 0, weightRevenue: 1_200 }), variable);
    const result = rollUpBreakEven({ products: [p1, noCost], mappedProductCount: 2, spend: { covered: 100, total: 100 }, variable });
    expect(result.state).toBe('PARTIAL');
    expect(result.roas).not.toBeNull();
    expect(result.missing.map((m) => m.code)).toContain('PRODUCT_COST_MISSING');
  });

  it('says a linked product with no sales has none', () => {
    const result = rollUpBreakEven({ products: [p1], mappedProductCount: 2, spend: { covered: 10, total: 10 }, variable });
    expect(result.state).toBe('PARTIAL');
    expect(result.missing.map((m) => m.code)).toContain('NO_SALES');
  });

  it('lowers the state with unlinked spend and is Unknown when most of the spend is unlinked', () => {
    const some = rollUpBreakEven({ products: [p1], mappedProductCount: 1, spend: { covered: 70, total: 100 }, variable });
    expect(some).toMatchObject({ state: 'PARTIAL', coveredSpendShare: 0.7 });
    expect(some.missing.map((m) => m.code)).toContain('UNMAPPED_SPEND');
    const little = rollUpBreakEven({ products: [p1], mappedProductCount: 1, spend: { covered: 30, total: 100 }, variable });
    expect(little).toMatchObject({ state: 'UNKNOWN', roas: null, coveredSpendShare: 0.3 });
  });

  it('is PARTIAL and says so when spend by ad is not available', () => {
    const result = rollUpBreakEven({ products: [p1], mappedProductCount: 1, spend: null, variable });
    expect(result).toMatchObject({ state: 'PARTIAL', coveredSpendShare: null });
    expect(result.missing.map((m) => m.code)).toContain('AD_SPEND_BY_AD_UNAVAILABLE');
  });

  it('never breaks even when the margin is zero or negative, instead of a huge ROAS', () => {
    const losing = productContribution(economics('p4', 1_000, 950), variable);
    const result = rollUpBreakEven({ products: [losing], mappedProductCount: 1, spend: { covered: 10, total: 10 }, variable });
    expect(result).toMatchObject({ roas: null, cpa: null, neverBreaksEven: true });
    expect(result.marginRatio!).toBeLessThanOrEqual(0.01);
    expect(result.missing.map((m) => m.code)).toContain('MARGIN_NOT_POSITIVE');
  });

  it('inherits an uncertain store cost ratio', () => {
    const partialVariable = variableCostRatio(statement({ paymentFees: line(null, 'PARTIAL', 100) }));
    const result = rollUpBreakEven({ products: [productContribution(economics('p1', 6_000, 3_000), partialVariable)], mappedProductCount: 1, spend: { covered: 1, total: 1 }, variable: partialVariable });
    expect(result.state).toBe('PARTIAL');
    expect(result.missing.map((m) => m.code)).toContain('VARIABLE_COSTS_MISSING');
  });
});

describe('return loss per product (AHM-266)', () => {
  it('leaves return loss out of the store ratio when each product carries its own, but keeps its state', () => {
    const v = variableCostRatio(statement({ returnLoss: line(null, 'PARTIAL', 400) }), { returnLossPerProduct: true });
    // (800 shipping + 300 fees + 100 other - 500 charged) / 10,000: the 400 of return loss is not in it.
    expect(v).toMatchObject({ ratio: 0.07, returnLossPerProduct: true, state: 'PARTIAL' });
  });

  it('gives a product that comes back more a lower margin, and the totals still add up to the statement', () => {
    const stmt = statement();
    const v = variableCostRatio(stmt, { returnLossPerProduct: true });
    // Two products with the same gross margin. Product b carries 350 of the 400 return loss.
    const a = productContribution(economics('a', 6_000, 3_000, { returnLoss: 50 }), v);
    const b = productContribution(economics('b', 4_000, 2_000, { returnLoss: 350 }), v);
    expect(a.grossRatio).toBe(b.grossRatio);
    expect(a.returnLossRatio).toBeCloseTo(50 / 6_000, 4);
    expect(b.returnLossRatio).toBeCloseTo(350 / 4_000, 4);
    expect(b.contributionRatio!).toBeLessThan(a.contributionRatio!);
    const total = (a.contributionRatio! * 6_000 + b.contributionRatio! * 4_000) / 10_000;
    expect(total).toBeCloseTo((10_000 - 5_000 + 500 - 800 - 300 - 400 - 100) / 10_000, 3);
  });

  it('says in the basis that return loss is taken per product, and shows the share', () => {
    const v = variableCostRatio(statement(), { returnLossPerProduct: true });
    const b = productContribution(economics('b', 4_000, 2_000, { returnLoss: 400 }), v);
    const result = rollUpBreakEven({ products: [b], mappedProductCount: 1, spend: { covered: 10, total: 10 }, variable: v });
    expect(result.basis).toContain('return loss these products carry (10% of revenue)');
    const plain = rollUpBreakEven({ products: [b], mappedProductCount: 1, spend: { covered: 10, total: 10 }, variable: variableCostRatio(statement()) });
    expect(plain.basis).not.toContain('return loss');
  });
});

it('the cost ratio is Partial when the revenue under it leaves out unreadable lines (docs/ORDER_DISCOUNTS.md)', () => {
  expect(variableCostRatio(statement(), { unreadableLines: true })).toMatchObject({ ratio: 0.11, state: 'PARTIAL', missing: [{ code: 'UNREADABLE_LINES' }] });
});

it('says the tax is not read, not that lines cannot be read, when that is why the ratio is an estimate (docs/SALES_WITHOUT_TAX.md)', () => {
  expect(variableCostRatio(statement(), { unreadableLines: true, taxNotRead: true })).toMatchObject({ state: 'PARTIAL', missing: [{ code: 'TAX_NOT_READ' }] });
});
