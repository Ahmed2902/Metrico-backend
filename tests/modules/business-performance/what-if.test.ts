import { describe, expect, it } from 'vitest';

import { productContribution, rollUpBreakEven, variableCostRatio } from '../../../src/modules/business-performance/break-even.js';
import type { Line, Statement, ValueState } from '../../../src/modules/business-performance/money-statement.js';
import { baselineFromStatement, buildWhatIf, evaluate } from '../../../src/modules/business-performance/what-if.js';

const line = (amount: number | null, state: ValueState = amount === null ? 'UNKNOWN' : 'KNOWN', knownAmount = amount ?? 0): Line => ({ amount, knownAmount, state, coverage: null, sources: [], notes: [] });

function statement(o: { fees?: Line; spend?: Line } = {}): Statement {
  return {
    orders: 100,
    revenue: { grossSales: line(0), discounts: line(0), refunds: line(0), netRevenue: line(10_000), shippingCharged: line(500) },
    costs: {
      cogs: { ...line(6_200), components: { unit: line(6_200), custom: line(0) } },
      shippingCost: line(800),
      paymentFees: { ...(o.fees ?? line(300)), components: { actual: line(0), estimated: line(0) } },
      returnLoss: { ...line(400), pendingAmount: 0 },
      otherCosts: { ...line(100), byCategory: {} },
    },
    adSpend: o.spend ?? line(2_000),
    fixedCosts: line(0),
    oneOffExpenses: line(0),
  } as unknown as Statement;
}

// Per order: price 100, product cost 62, shipping 8, fees 3, return loss 4, other 1, shipping charged 5 → profit 27 (27%).
const noCourier = () => baselineFromStatement(statement(), { rate: null, courierConnected: false });
const withCourier = () => baselineFromStatement(statement(), { rate: 0.8, courierConnected: true });

describe('what-if (AHM-296)', () => {
  it('with no change, break-even equals the AHM-249 break-even for the same range', () => {
    const stmt = statement();
    const variable = variableCostRatio(stmt);
    const product = productContribution({ productId: 'all', lines: 10, knownLines: 10, revenue: 10_000, cogs: 6_200, weightRevenue: 10_000 }, variable);
    const campaign = rollUpBreakEven({ products: [product], mappedProductCount: 1, spend: { covered: 1, total: 1 }, variable });
    const today = evaluate(noCourier());
    expect(today.breakEvenRoas).toBe(campaign.roas);
    expect(today.breakEvenCpa).toBe(campaign.cpa);
    expect(today).toMatchObject({ profitPerOrder: 27, contributionMargin: 0.27, roasHeadroom: 1.3 });
  });

  it('changing the price changes only what depends on it', () => {
    const base = noCourier();
    const r = evaluate(base, { price: 150 });
    expect(r).toMatchObject({ price: 150, profitPerOrder: 77, breakEvenCpa: 77 });
    expect(r.breakEvenRoas).toBeCloseTo(1.95, 2);
    // A different input leaves the others as they were.
    const cost = evaluate(base, { productCost: 72 });
    expect(cost.profitPerOrder).toBe(17);
    expect(cost.price).toBe(100);
  });

  it('with a courier the delivery rate scales return loss per failed order', () => {
    const base = withCourier();
    expect(base.inputs.deliveryRate).toBe(0.8);
    // 4 per order at 20% failed = 20 per failed order; at 60% delivered 40% fail = 8.
    expect(evaluate(base, { deliveryRate: 0.6 }).profitPerOrder).toBe(23);
    expect(evaluate(base, { deliveryRate: 0.8 }).profitPerOrder).toBe(27);
  });

  it('without a courier the delivery rate starts empty and a typed one is Assumed', () => {
    const base = noCourier();
    expect(base.inputs.deliveryRate).toBeNull();
    const w = buildWhatIf(base, { deliveryRate: 0.6 });
    expect(w.inputs.find((i) => i.key === 'deliveryRate')).toMatchObject({ today: null, scenario: 0.6, changed: true, state: 'ASSUMED' });
    // Each undelivered order costs the shipping already paid: 4 + 0.4 × 8.
    expect(w.scenario.profitPerOrder).toBe(23.8);
    expect(w.today.profitPerOrder).toBe(27);
  });

  it('an unknown cost is Unknown, never zero, and says which input', () => {
    const base = baselineFromStatement(statement({ fees: line(null, 'PARTIAL', 200) }), { rate: null, courierConnected: false });
    const r = evaluate(base);
    expect(r.profitPerOrder).toBeNull();
    expect(r.breakEvenRoas).toBeNull();
    expect(r.unknownInputs).toContain('paymentFees');
    // Typing the missing number makes it computable.
    expect(evaluate(base, { paymentFees: 3 }).profitPerOrder).toBe(27);
  });

  it('flags a scenario that never breaks even', () => {
    const r = evaluate(noCourier(), { productCost: 95 });
    expect(r).toMatchObject({ neverBreaksEven: true, breakEvenRoas: null, breakEvenCpa: null });
  });
});

describe('what-if scenarios (batch)', () => {
  it('reads the store once and gives each scenario its own result, with delivery rate typed in percent', async () => {
    const { WhatIfService } = await import('../../../src/modules/business-performance/what-if.service.js');
    let reads = 0;
    const money = { read: async () => { reads += 1; return { range: { from: 'a', to: 'b', timezone: 'UTC' }, currency: 'USD', courier: { connected: false }, total: statement() } as never; } };
    const service = new WhatIfService(money, { read: async () => { throw new Error('no courier'); } } as never);
    const result = await service.readScenarios('s', { days: 30 }, [{ label: 'Price up', overrides: { price: 120 } }, { label: 'Cheaper stock', overrides: { productCost: 50 } }]);
    expect(reads).toBe(1);
    expect(result.scenarios).toHaveLength(2);
    expect(result.scenarios[0]!.scenario.price).toBe(120);
    expect(result.scenarios[1]!.scenario.profitPerOrder).toBe(39);
    expect(result.today.profitPerOrder).toBe(27);
  });
});

describe('what-if with lines that cannot be read (docs/ORDER_DISCOUNTS.md)', () => {
  it('has no price per order and no ROAS from the readable part, only when the switch is on', () => {
    // 100 orders of 200 = 20,000, half unreadable: 10,000 over 100 orders would be 100 each, and the ROAS would be halved.
    const half = statement();
    half.revenue.netRevenue = line(null, 'PARTIAL', 10_000);
    const off = baselineFromStatement(half, { rate: null, courierConnected: false });
    expect([off.inputs.price, off.currentRoas]).toEqual([100, 5]);
    const on = baselineFromStatement(half, { rate: null, courierConnected: false }, { unreadableLines: true });
    expect([on.inputs.price, on.currentRoas, on.state]).toEqual([null, null, 'PARTIAL']);
    expect(on.missing.map((m) => m.code)).toContain('UNREADABLE_LINES');
    expect(evaluate(on).breakEvenRoas).toBeNull();
    // What the merchant types is still used.
    expect(evaluate(on, { price: 200 }).price).toBe(200);
  });
});

describe('ad plan', () => {
  it('derives the other three from the one typed; Unknown fixed costs make net profit Unknown', async () => {
    const { adPlan } = await import('../../../src/modules/business-performance/what-if.js');
    const base = { orders: 100, price: 100, profitPerOrder: 27, fixedAndOneOff: 500 };
    expect(adPlan({ ...base, target: { kind: 'roas', value: 10 } })).toEqual({ roas: 10, adSpend: 1000, adCostPerOrder: 10, netProfit: 1200, netMargin: 0.12 });
    expect(adPlan({ ...base, target: { kind: 'adSpend', value: 1000 } }).roas).toBe(10);
    expect(adPlan({ ...base, target: { kind: 'adCostPerOrder', value: 10 } }).adSpend).toBe(1000);
    expect(adPlan({ ...base, target: { kind: 'netProfit', value: 1200 } })).toMatchObject({ adSpend: 1000, roas: 10 });
    expect(adPlan({ ...base, fixedAndOneOff: null, target: { kind: 'roas', value: 10 } }).netProfit).toBeNull();
    expect(adPlan({ ...base, profitPerOrder: null, target: { kind: 'roas', value: 10 } }).adSpend).toBeNull();
  });
});
