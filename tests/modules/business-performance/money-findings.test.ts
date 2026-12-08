import { describe, expect, it, vi } from 'vitest';

import { buildMoneyStatement, knownValue, measure, unknownValue, type DayMoney, type OrderMoney } from '../../../src/modules/business-performance/money-statement.js';
import { moneyFindingDrafts, type MoneyFindingInput, type MoneyCourierMode } from '../../../src/modules/business-performance/money-findings.js';
import { createMoneyFindingSource } from '../../../src/modules/business-performance/money-findings.source.js';
import { findingRegistry } from '../../../src/modules/intelligence/index.js';
import { FindingsService } from '../../../src/modules/intelligence/findings/findings.service.js';

const order = (over: Partial<OrderMoney> = {}): OrderMoney => ({
  date: '2026-03-02',
  grossSales: knownValue(1000),
  discounts: knownValue(0),
  refunds: knownValue(0),
  shippingCharged: knownValue(50),
  shippingCost: knownValue(50),
  shippingSource: 'SHOPIFY_SHIPPING_CHARGE',
  cogsUnit: knownValue(400),
  cogsCustom: measure(),
  paymentFeesActual: measure(),
  paymentFeesEstimated: knownValue(20),
  otherCosts: {},
  otherCostsUnknown: 0,
  otherCostsTotal: 0,
  ...over,
});
const day = (date: string, over: Partial<DayMoney> = {}): DayMoney => ({ date, adSpend: [], fixed: 0, oneOff: 0, returnLoss: 0, returnLossPending: 0, fixedUnavailable: 0, oneOffUnavailable: 0, returnLossUnknown: 0, ...over });
const many = (n: number, over: Partial<OrderMoney> = {}) => Array.from({ length: n }, () => order(over));
const statement = (orders: OrderMoney[], dayOver: Partial<DayMoney> = {}) =>
  buildMoneyStatement({ from: '2026-03-02', to: '2026-03-02', groupBy: 'month', orders, days: [day('2026-03-02', dayOver)], noAdChannels: true }).total;

const input = (over: Partial<MoneyFindingInput> = {}): MoneyFindingInput => ({
  currency: 'EGP',
  range: { from: '2026-03-02', to: '2026-03-02' },
  total: statement(many(20)),
  comparison: { range: { from: '2026-02-28', to: '2026-03-01' }, total: statement(many(20)) },
  courierMode: 'NO_COURIER',
  orders: 20,
  goals: { targetMarginPercent: null },
  ...over,
});
const ids = (i: MoneyFindingInput) => moneyFindingDrafts(i).map((d) => d.ruleId);
const BOTH_MODES: MoneyCourierMode[] = ['NO_COURIER', 'COURIER_CONNECTED_OUTCOMES_PENDING'];

describe.each(BOTH_MODES)('Money findings (%s)', (courierMode) => {
  it('raises nothing for a healthy store with no goal', () => {
    expect(ids(input({ courierMode }))).toEqual([]);
  });

  it('flags a margin below the target and states the numbers', () => {
    // Per order: revenue 1000 + 50 shipping; costs 400 + 50 + 20. Net profit 580 / 1050 = 55.24%.
    const drafts = moneyFindingDrafts(input({ courierMode, goals: { targetMarginPercent: 60 } }));
    const margin = drafts.find((d) => d.ruleId === 'money_margin_below_target')!;
    expect(margin.evidence).toMatchObject({ marginPercent: 55.24, targetMarginPercent: 60 });
    expect(margin.summary).toContain('55.2%');
    expect(margin.limitations.map((l) => l.code)).toEqual(courierMode === 'NO_COURIER' ? [] : ['COURIER_OUTCOMES_PENDING']);
  });

  it('stays silent when margin meets the target or no target is set', () => {
    expect(ids(input({ courierMode, goals: { targetMarginPercent: 40 } }))).toEqual([]);
  });

  it('does not judge margin when profit is not fully known', () => {
    const total = statement([...many(15), ...many(5, { cogsUnit: unknownValue() })]);
    expect(total.netProfit.state).not.toBe('KNOWN');
    expect(ids(input({ courierMode, total, goals: { targetMarginPercent: 90 } }))).not.toContain('money_margin_below_target');
  });

  it('flags a rising shipping loss against the previous period only', () => {
    const loss = statement(many(20, { shippingCost: knownValue(120) }));
    const prev = statement(many(20, { shippingCost: knownValue(60) }));
    const drafts = moneyFindingDrafts(input({ courierMode, total: loss, comparison: { range: { from: '2026-02-28', to: '2026-03-01' }, total: prev } }));
    expect(drafts.map((d) => d.ruleId)).toContain('money_shipping_loss_rising');
    expect(ids(input({ courierMode, total: loss, comparison: null }))).not.toContain('money_shipping_loss_rising');
  });

  it('flags unknown payment fees only above the share threshold', () => {
    const some = statement([...many(15), ...many(5, { paymentFeesEstimated: unknownValue() })]);
    const draft = moneyFindingDrafts(input({ courierMode, total: some })).find((d) => d.ruleId === 'money_payment_fees_unknown')!;
    expect(draft.evidence).toMatchObject({ unknownShare: 0.25 });
    const few = statement([...many(19), order({ paymentFeesEstimated: unknownValue() })]);
    expect(ids(input({ courierMode, total: few }))).not.toContain('money_payment_fees_unknown');
  });

  it('flags low cost coverage and never reports a profit for it', () => {
    const total = statement([...many(10), ...many(10, { cogsUnit: unknownValue() })]);
    const draft = moneyFindingDrafts(input({ courierMode, total })).find((d) => d.ruleId === 'money_cost_coverage_low')!;
    expect(draft.evidence).toMatchObject({ costCoverage: 0.5 });
    expect(total.netProfit.amount).toBeNull();
  });

  it('flags a cost growing faster than revenue, one finding per cost line', () => {
    const total = statement(many(20, { cogsUnit: knownValue(700), shippingCost: knownValue(50) }));
    const prev = statement(many(20, { cogsUnit: knownValue(400) }));
    const drafts = moneyFindingDrafts(input({ courierMode, total, comparison: { range: { from: '2026-02-28', to: '2026-03-01' }, total: prev } }));
    const grown = drafts.filter((d) => d.ruleId === 'money_cost_outgrowing_revenue');
    expect(grown.map((d) => d.externalEntityId)).toEqual(['cogs']);
    expect(grown[0]!.evidence).toMatchObject({ changes: { cost: 0.75, netRevenue: 0 } });
  });

  it('raises nothing with too few orders', () => {
    expect(moneyFindingDrafts(input({ courierMode, orders: 5, goals: { targetMarginPercent: 99 } }))).toEqual([]);
  });

  it('every draft converts to a Finding with a registered area and no invented impact', () => {
    const total = statement([...many(10), ...many(10, { cogsUnit: unknownValue(), paymentFeesEstimated: unknownValue() })]);
    const drafts = moneyFindingDrafts(input({ courierMode, total, goals: { targetMarginPercent: 99 } }));
    expect(drafts.length).toBeGreaterThan(0);
    for (const draft of drafts) {
      const finding = findingRegistry.toFinding(draft, { storeId: '11111111-1111-4111-8111-111111111111', now: new Date('2026-03-03T00:00:00Z'), courierMode: courierMode === 'NO_COURIER' ? 'none' : 'bosta' });
      expect(finding).not.toBeNull();
      expect(finding!.area).toBe('MONEY');
      expect(finding!.impact).toMatchObject({ amount: null, state: 'UNKNOWN' });
      expect(finding!.evidence.every((e) => e.value === null || e.state !== 'UNKNOWN')).toBe(true);
    }
  });
});

describe('money finding source', () => {
  it('reads the statement and the Brain goal, and throws when the statement cannot be read', async () => {
    const total = statement(many(20));
    const money = {
      read: vi.fn().mockResolvedValue({ currency: 'EGP', range: { from: '2026-03-02', to: '2026-03-02' }, total, comparison: null, courier: { mode: 'NO_COURIER' }, orders: { counted: 20 } }),
    };
    const brain = { read: vi.fn().mockResolvedValue({ sections: { GOALS: { value: { targetMarginPercent: 80 } } } }) };
    const source = createMoneyFindingSource({ money: money as never, brain: brain as never });
    const drafts = await source('11111111-1111-4111-8111-111111111111', new Date());
    expect(drafts.map((d) => d.ruleId)).toEqual(['money_margin_below_target']);
    expect(money.read).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', expect.objectContaining({ days: 30, compare: true }));

    money.read.mockRejectedValue(new Error('boom'));
    await expect(source('x', new Date())).rejects.toThrow('boom');
  });

  it('is added to the generator once and its drafts reach the build', async () => {
    const storeId = '11111111-1111-4111-8111-111111111111';
    const repository = { courierMode: vi.fn().mockResolvedValue('none') };
    const intelligence = { snapshot: vi.fn().mockResolvedValue({ recommendations: [], dataQuality: [] }) };
    const service = new FindingsService(repository as never, intelligence as never, findingRegistry, () => new Date('2026-03-03T00:00:00Z'), async () => new Map());
    const source = vi.fn().mockResolvedValue(moneyFindingDrafts(input({ goals: { targetMarginPercent: 99 } })));
    service.registerSource(source).registerSource(source);
    const built = await service.build(storeId);
    expect(source).toHaveBeenCalledTimes(1);
    expect(built.findings.map((f) => f.ruleId)).toEqual(['money_margin_below_target']);
    expect(built.unregisteredRules).toEqual([]);

    source.mockRejectedValue(new Error('statement unreadable'));
    await expect(service.build(storeId)).rejects.toThrow('statement unreadable');
  });
});

describe('Money history findings (sustained weekly trends)', () => {
  const weekStatement = (cogs: number, adSpend: number) =>
    buildMoneyStatement({
      from: '2026-03-02',
      to: '2026-03-02',
      groupBy: 'month',
      orders: many(20, { cogsUnit: knownValue(cogs) }),
      days: [day('2026-03-02', { adSpend: [{ provider: 'META', amount: adSpend, unavailable: 0 }] })],
      noAdChannels: false,
      connectedChannels: ['META'],
    }).total;
  const weeks = (cogsList: number[], adList: number[]) =>
    cogsList.map((cogs, i) => ({ from: `2026-03-${String(2 + i * 7).padStart(2, '0')}`, to: `2026-03-${String(8 + i * 7).padStart(2, '0')}`, statement: weekStatement(cogs, adList[i]!) }));
  const withHistory = (history: ReturnType<typeof weeks>) => input({ history });

  it('flags margin, ad share and product cost that worsen every week, with the weekly numbers as evidence', () => {
    const drafts = moneyFindingDrafts(withHistory(weeks([300, 350, 400, 450], [1000, 2000, 3000, 4000])));
    expect(drafts.map((d) => d.ruleId)).toEqual(
      expect.arrayContaining(['money_margin_sustained_decline', 'money_ad_cost_share_rising', 'money_product_cost_share_rising']),
    );
    const ad = drafts.find((d) => d.ruleId === 'money_ad_cost_share_rising')!;
    expect(ad.evidence).toMatchObject({ weeksCompared: 4, movement: { worseWeeks: 3 } });
    expect(Object.keys(ad.evidence.weeks as object)).toHaveLength(4);
    expect(ad.observationStart.toISOString().slice(0, 10)).toBe('2026-03-02');
  });

  it('stays silent when the weeks bounce, improve, or there is too little history', () => {
    expect(ids(withHistory(weeks([300, 450, 350, 400], [1000, 3000, 2000, 2500])))).toEqual([]);
    expect(ids(withHistory(weeks([450, 400, 350, 300], [4000, 3000, 2000, 1000])))).toEqual([]);
    expect(ids(withHistory(weeks([300, 350, 400], [1000, 2000, 3000])))).toEqual([]);
    expect(ids(input())).toEqual([]);
  });

  it('does not call a trend when a week is not fully known', () => {
    const unknown = weeks([300, 350, 400, 450], [1000, 2000, 3000, 4000]);
    unknown[2] = { ...unknown[2]!, statement: buildMoneyStatement({ from: '2026-03-16', to: '2026-03-16', groupBy: 'month', orders: many(20, { cogsUnit: unknownValue() }), days: [day('2026-03-16')], noAdChannels: true }).total };
    expect(ids(withHistory(unknown))).not.toContain('money_product_cost_share_rising');
  });
});
