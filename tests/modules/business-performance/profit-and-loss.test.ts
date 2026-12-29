import { describe, expect, it, vi } from 'vitest';

import { buildMoneyStatement, type DayMoney, type OrderMoney } from '../../../src/modules/business-performance/money-statement.js';
import { ProfitAndLossService } from '../../../src/modules/business-performance/profit-and-loss.service.js';
import { capDetail, compareProfitAndLoss, monthRanges, profitAndLossDetail, profitAndLossFigures, type PnlExpenseGroup, type PnlInput } from '../../../src/modules/business-performance/profit-and-loss.js';

const known = (amount: number) => ({ amount, known: 1, total: 1 });
const nothing = { amount: 0, known: 0, total: 0 };
const order = (over: Partial<OrderMoney> = {}): OrderMoney => ({
  date: '2026-03-10', grossSales: known(100_000), discounts: known(8_000), refunds: known(6_000), shippingCharged: known(5_000), shippingCost: known(7_500), shippingSource: 'MERCHANT_RULE',
  cogsUnit: known(34_000), cogsCustom: nothing, paymentFeesActual: known(1_200), paymentFeesEstimated: nothing, otherCosts: { PACKAGING: 500 }, otherCostsUnknown: 0, otherCostsTotal: 1, ...over,
});
const day = (over: Partial<DayMoney> = {}): DayMoney => ({
  date: '2026-03-10', adSpend: [{ provider: 'META', amount: 15_000, unavailable: 0 }, { provider: 'TIKTOK', amount: 4_000, unavailable: 0 }], fixed: 16_000, oneOff: 0,
  returnLoss: 800, returnLossPending: 0, fixedUnavailable: 0, oneOffUnavailable: 0, returnLossUnknown: 0, ...over,
});
const statement = (orders: OrderMoney[], days: DayMoney[] = [day()], withoutTax = false) =>
  buildMoneyStatement({ from: '2026-03-01', to: '2026-03-31', groupBy: 'month', orders, days, noAdChannels: false, connectedChannels: ['META', 'TIKTOK'], withoutTax }).total;

const group = (name: string, amount: number, category = 'OTHER', id: string | null = name): PnlExpenseGroup => ({ id, name, category, amount, knownAmount: amount, notConverted: 0 });
const noGaps = { unitsWithoutCost: 0, ordersWithoutFee: 0, ordersWithoutShippingCost: 0, returnedOrdersNotChecked: 0, refundsWithoutProduct: 0, unreadableLines: 0, ordersTaxNotRead: 0 };
const input = (over: Partial<PnlInput> = {}): PnlInput => ({
  month: '2026-03', to: '2026-03-31', total: statement([order()]), groups: [group('Software', 1_000), group('Salaries', 10_000), group('Rent', 5_000)], cashOnly: null,
  gaps: noGaps, truncated: false, adsBlocked: false, adChannels: null, pendingReturnLoss: 0, ...over,
});
const byKey = (i: PnlInput) => new Map(profitAndLossFigures(i).map((line) => [line.key, line]));
const amounts = (i: PnlInput) => Object.fromEntries(profitAndLossFigures(i).map((line) => [line.key, line.amount]));

describe('the monthly profit and loss (docs/PROFIT_AND_LOSS.md)', () => {
  it('the worked example, in the order of the contract', () => {
    expect(amounts(input())).toEqual({
      grossSales: 100_000, discounts: 8_000, refunds: 6_000, netSales: 86_000, productCosts: 34_000, grossProfit: 52_000,
      shippingCharged: 5_000, shippingCost: 7_500, paymentFees: 1_200, returnLosses: 800, otherOrderCosts: 500, profitBeforeAds: 47_000,
      'ads:META': 15_000, 'ads:TIKTOK': 4_000, profitAfterAds: 28_000,
      'expense:Salaries': 10_000, 'expense:Rent': 5_000, 'expense:Software': 1_000, netProfit: 12_000,
    });
    expect(Object.keys(amounts(input()))).toEqual(['grossSales', 'discounts', 'refunds', 'netSales', 'productCosts', 'grossProfit', 'shippingCharged', 'shippingCost', 'paymentFees', 'returnLosses', 'otherOrderCosts', 'profitBeforeAds', 'ads:META', 'ads:TIKTOK', 'profitAfterAds', 'expense:Salaries', 'expense:Rent', 'expense:Software', 'netProfit']);
  });

  it('says how much VAT sales and profit still hold, on both lines, and changes no figure', () => {
    const lines = byKey(input({ vatInSales: { orders: 7, amount: 1148.17 } }));
    const note = { code: 'VAT_IN_SALES', amount: 1148.17, count: 7 };
    expect(lines.get('grossSales')!.notes).toEqual([note]);
    expect(lines.get('netProfit')!.notes[0]).toEqual(note);
    expect(lines.get('netProfit')!.amount).toBe(12_000);
    // An order whose VAT is not read yet: the amount is only the known part.
    expect(byKey(input({ vatInSales: { orders: 7, amount: 1148.17, unread: 1 } })).get('grossSales')!.notes).toEqual([{ ...note, atLeast: true }]);
  });

  it('a product without a cost: every profit below it is Unknown and says what is missing; sales stay', () => {
    const total = statement([order({ cogsUnit: { amount: 33_400, known: 1, total: 2 } })]);
    const lines = byKey(input({ total, gaps: { ...noGaps, unitsWithoutCost: 3 } }));
    expect(lines.get('netSales')).toMatchObject({ amount: 86_000, state: 'KNOWN' });
    expect(lines.get('productCosts')).toMatchObject({ amount: null, knownAmount: 33_400, state: 'PARTIAL' });
    for (const key of ['grossProfit', 'profitBeforeAds', 'profitAfterAds', 'netProfit']) expect(lines.get(key)).toMatchObject({ amount: null, missing: [{ code: 'PRODUCT_COST', count: 3, fixPath: '/app/finance?tab=costs' }] });
  });

  it('every line Money shows is Money’s, and the lines add up, on 500 random months', () => {
    let seed = 20261225;
    const next = (max: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % max;
    const some = () => known(next(1_000_000) / 100);
    const maybe = () => (next(12) === 0 ? { amount: next(100_000) / 100, known: 1, total: 2 } : some());
    for (let run = 0; run < 500; run += 1) {
      const orders = Array.from({ length: next(4) }, () => order({ grossSales: maybe(), discounts: some(), refunds: some(), shippingCharged: maybe(), shippingCost: maybe(), cogsUnit: maybe(), paymentFeesActual: some(), otherCosts: { PACKAGING: next(100) } }));
      const expense = [group('A', next(10_000) / 100), group('B', next(10_000) / 100, 'RENT', null)];
      const fixed = Math.round((expense[0]!.amount! + expense[1]!.amount!) * 100) / 100;
      const total = statement(orders, [day({ fixed, returnLoss: next(1000) / 100, returnLossUnknown: next(8) === 0 ? 1 : 0 })], next(2) === 0);
      const lines = byKey(input({ total, groups: expense }));
      const same: Array<[string, { amount: number | null; knownAmount: number }]> = [
        ['grossSales', total.revenue.grossSales], ['discounts', total.revenue.discounts], ['refunds', total.revenue.refunds], ['netSales', total.revenue.netRevenue], ['productCosts', total.costs.cogs],
        ['shippingCharged', total.revenue.shippingCharged], ['shippingCost', total.costs.shippingCost], ['paymentFees', total.costs.paymentFees], ['returnLosses', total.costs.returnLoss], ['otherOrderCosts', total.costs.otherCosts],
        ['profitBeforeAds', total.contributionBeforeAds], ['profitAfterAds', total.contributionAfterAds], ['netProfit', total.netProfit],
      ];
      for (const [key, line] of same) expect([key, lines.get(key)!.amount, lines.get(key)!.knownAmount]).toEqual([key, line.amount, line.knownAmount]);
      // Signed, the lines between two totals add up to the second one.
      const signed = (...keys: string[]) => keys.reduce((sum, key) => sum + (lines.get(key)?.sign ?? 0) * (lines.get(key)?.knownAmount ?? 0), 0);
      const taxLine = lines.has('taxInPrices') ? ['taxInPrices'] : [];
      expect(signed('grossSales', 'discounts', 'refunds', ...taxLine)).toBeCloseTo(lines.get('netSales')!.knownAmount, 4);
      expect(lines.get('netSales')!.knownAmount - lines.get('productCosts')!.knownAmount).toBeCloseTo(lines.get('grossProfit')!.knownAmount, 4);
      expect(lines.get('grossProfit')!.knownAmount + signed('shippingCharged', 'shippingCost', 'paymentFees', 'returnLosses', 'otherOrderCosts')).toBeCloseTo(lines.get('profitBeforeAds')!.knownAmount, 4);
      expect(lines.get('profitAfterAds')!.knownAmount + signed('expense:A', 'expense:OLDER:RENT')).toBeCloseTo(lines.get('netProfit')!.knownAmount, 4);
    }
  });

  it('older costs without a group get one fixed label per category, and an unconverted group is not 0', () => {
    const lines = byKey(input({ groups: [group('x', 100, 'OPERATIONS', null), group('y', 50, 'OPERATIONS', null), { id: 'g', name: 'Hosting', category: 'MARKETING', amount: null, knownAmount: 0, notConverted: 2 }] }));
    expect(lines.get('expense:OLDER:OPERATIONS')).toMatchObject({ label: 'Operations (without a group)', amount: 150, category: 'OPERATIONS', id: null });
    expect(lines.get('expense:g')).toMatchObject({ amount: null, state: 'UNKNOWN', category: 'MARKETING', missing: [{ code: 'EXCHANGE_RATE', count: 2, fixPath: '/app/finance?tab=entries&month=2026-03' }] });
  });

  it('notes are true and take nothing away; a stopped channel and a blocked plan say why', () => {
    const channels = [{ provider: 'META' as const, state: 'CURRENT' as const, knownThrough: '2026-03-29' }];
    const noted = byKey(input({ adChannels: channels, pendingReturnLoss: 40 }));
    expect(noted.get('netProfit')).toMatchObject({ amount: 12_000, notes: [{ code: 'RETURNS_NOT_CONFIRMED', amount: 40 }, { code: 'ADS_KNOWN_UP_TO', date: '2026-03-29' }] });
    const stopped = statement([order()], [day({ adSpend: [{ provider: 'META', amount: 1, unavailable: 1 }] })]);
    expect(byKey(input({ total: stopped, adChannels: [{ provider: 'META', state: 'STOPPED', knownThrough: null }] })).get('ads:META')!.missing).toMatchObject([{ code: 'ADS_STOPPED', fixPath: '/app/integrations#meta-integration' }]);
    expect(byKey(input({ total: stopped, adsBlocked: true })).get('ads:META')!.missing).toMatchObject([{ code: 'ADS_NOT_AVAILABLE' }]);
  });

  it('a total counts every unconverted payment, keeps both ad links, and each sales line says only its own reasons', () => {
    const unconverted = (id: string, n: number): PnlExpenseGroup => ({ id, name: id, category: 'OTHER', amount: null, knownAmount: 0, notConverted: n });
    const total = statement([order({ grossSales: { amount: 0, known: 0, total: 1 }, refunds: { amount: 0, known: 0, total: 1 } })], [day({ adSpend: [{ provider: 'META', amount: 1, unavailable: 1 }, { provider: 'TIKTOK', amount: 1, unavailable: 1 }] })]);
    const lines = byKey(input({ total, groups: [unconverted('a', 1), unconverted('b', 2)], gaps: { ...noGaps, refundsWithoutProduct: 1, unreadableLines: 1 } }));
    const missing = lines.get('netProfit')!.missing;
    expect(missing.find((m) => m.code === 'EXCHANGE_RATE')!.count).toBe(3);
    expect(missing.filter((m) => m.code === 'ADS_OTHER_CURRENCY').map((m) => m.fixPath)).toEqual(['/app/integrations#meta-integration', '/app/integrations#tiktok-integration']);
    expect(lines.get('grossSales')!.missing.map((m) => m.code)).toEqual(['LINE_NOT_READABLE']);
    expect(lines.get('refunds')!.missing.map((m) => m.code)).toContain('REFUND_WITHOUT_PRODUCT');
  });

  it('a disconnected channel is said on its line only, stopped only when it was not read for those days, and channels keep their order', () => {
    const partial = statement([order()], [day({ adSpend: [{ provider: 'META', amount: 1, unavailable: 1 }] })]);
    const later = byKey(input({ total: partial, adChannels: [{ provider: 'META', state: 'STOPPED', knownThrough: '2026-05-01' }] }));
    expect(later.get('ads:META')!.missing[0]!.code).toBe('ADS_OTHER_CURRENCY');
    const early = byKey(input({ total: partial, adChannels: [{ provider: 'META', state: 'CURRENT', knownThrough: '2026-05-01', knownFrom: '2026-03-10' }] }));
    expect(early.get('ads:META')!.missing[0]!.code).toBe('ADS_BEFORE_FIRST_READ');
    const gone = byKey(input({ adChannels: [{ provider: 'META', state: 'DISCONNECTED', knownThrough: '2026-03-20' }] }));
    expect(gone.get('ads:META')!.notes).toEqual([{ code: 'ADS_DISCONNECTED', date: '2026-03-20' }]);
    expect(gone.get('netProfit')!.notes).toEqual([]);
    const before = profitAndLossFigures(input());
    const now = profitAndLossFigures(input({ total: buildMoneyStatement({ from: '2026-03-01', to: '2026-03-31', groupBy: 'month', orders: [order()], days: [day({ adSpend: [{ provider: 'TIKTOK', amount: 5, unavailable: 0 }] })], noAdChannels: false, connectedChannels: ['TIKTOK'] }).total }));
    expect(compareProfitAndLoss(now, before).map((l) => l.key).filter((k) => k.startsWith('ads:'))).toEqual(['ads:META', 'ads:TIKTOK']);
  });

  it('says on the return line how many orders count as back in stock by the setting', () => {
    expect(byKey(input({ returnsBySetting: 3 })).get('returnLosses')!.notes).toEqual([{ code: 'RETURNS_BY_SETTING', count: 3 }]);
  });

  it('more orders than one read allows: every line made of orders is Unknown, not a part', () => {
    const lines = byKey(input({ truncated: true }));
    for (const key of ['grossSales', 'netSales', 'productCosts', 'netProfit']) expect(lines.get(key)).toMatchObject({ amount: null, state: 'UNKNOWN', missing: [{ code: 'TOO_MANY_ORDERS' }] });
    expect(lines.get('expense:Rent')!.amount).toBe(5_000);
  });

  it('too many orders says so, and keeps what is missing for another reason', () => {
    const unconverted: PnlExpenseGroup = { id: 'a', name: 'a', category: 'OTHER', amount: null, knownAmount: 0, notConverted: 2 };
    const stopped = statement([order()], [day({ adSpend: [{ provider: 'META', amount: 1, unavailable: 1 }] })]);
    const lines = byKey(input({ total: stopped, truncated: true, groups: [unconverted], adChannels: [{ provider: 'META', state: 'STOPPED', knownThrough: null }], gaps: { ...noGaps, unitsWithoutCost: 3 } }));
    expect(lines.get('netProfit')!.missing.map((m) => [m.code, m.count])).toEqual([['TOO_MANY_ORDERS', null], ['ADS_STOPPED', null], ['EXCHANGE_RATE', 2]]);
  });

  it('compares with the month before: change, percent only over a positive figure, and a group that ended stays as 0', () => {
    const before = profitAndLossFigures(input({ groups: [group('Rent', 4_000), group('Loan office', 700)] }));
    const lines = new Map(compareProfitAndLoss(profitAndLossFigures(input()), before).map((l) => [l.key, l]));
    expect(lines.get('expense:Rent')).toMatchObject({ previous: 4_000, change: 1_000, changePercent: 25 });
    expect(lines.get('expense:Salaries')).toMatchObject({ previous: 0, change: 10_000, changePercent: null });
    // Rent of 100 the month before: 4,900% up says nothing, the money does.
    const small = profitAndLossFigures(input({ groups: [group('Rent', 100)] }));
    expect(compareProfitAndLoss(profitAndLossFigures(input()), small).find((line) => line.key === 'expense:Rent')).toMatchObject({ previous: 100, change: 4_900, changePercent: null });
    expect(lines.get('expense:Loan office')).toMatchObject({ amount: 0, previous: 700, change: -700 });
    expect([...lines.keys()].indexOf('expense:Loan office')).toBeLessThan([...lines.keys()].indexOf('netProfit'));
    const first = compareProfitAndLoss(profitAndLossFigures(input()), null);
    expect(first.every((l) => l.previous === null && l.previousState === 'NONE' && l.change === null)).toBe(true);
  });

  it.each([
    ['2026-02', '2026-03-20', '2026-02-28', '2026-01-01', '2026-01-31', true],
    ['2028-02', '2028-03-20', '2028-02-29', '2028-01-01', '2028-01-31', true],
    ['2026-03', '2026-03-15', '2026-03-15', '2026-02-01', '2026-02-15', false],
    ['2026-03', '2026-03-30', '2026-03-30', '2026-02-01', '2026-02-28', false],
    ['2026-03', '2026-03-31', '2026-03-31', '2026-02-01', '2026-02-28', false],
    ['2026-01', '2026-02-01', '2026-01-31', '2025-12-01', '2025-12-31', true],
  ])('the days of %s on %s', (month, today, to, previousFrom, previousTo, complete) => {
    expect(monthRanges(month, today)).toMatchObject({ range: { from: `${month}-01`, to }, previousRange: { from: previousFrom, to: previousTo }, complete });
  });
});

describe('the service', () => {
  const setup = (on = true, firstOrder: string | null = '2026-02-10T10:00:00Z') => {
    const period = vi.fn().mockResolvedValue({ total: statement([order()]), rows: [], quality: [], counts: { counted: 1, cancelled: 0, otherCurrency: 0 }, truncated: false, taxNotRead: 0, ads: { blocked: null }, adChannels: null, pendingReturnLoss: 0, shipping: { courierConnected: false } });
    const service = new ProfitAndLossService(
      { period, defaultBasis: async () => 'ORDER_PLACED' } as never,
      { groups: async () => [] },
      { cashOnly: async () => null },
      { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }), firstOrderAt: async () => (firstOrder ? new Date(firstOrder) : null) } as never,
      { isEnabledOrThrow: async (_s: string, key: string) => (key === 'profit-and-loss' ? on : false) },
      async () => ({ discountNet: false, withoutTax: false }),
      () => new Date('2026-03-15T12:00:00Z'),
    );
    return { service, period };
  };

  it('is not there with the flag off, and reads nothing', async () => {
    const { service, period } = setup(false);
    await expect(service.read('s', {})).rejects.toMatchObject({ statusCode: 404, code: 'PROFIT_AND_LOSS_NOT_ENABLED' });
    expect(period).not.toHaveBeenCalled();
  });

  it('gives the current month against the same days before, and says sales are assumed', async () => {
    const { service, period } = setup();
    const answer = await service.read('s', {});
    expect(answer).toMatchObject({ month: '2026-03', firstMonth: '2026-02', currentMonth: '2026-03', complete: false, range: { from: '2026-03-01', to: '2026-03-15' }, previousRange: { from: '2026-02-01', to: '2026-02-15' }, revenue: { assumed: true } });
    expect(period.mock.calls.map((c) => [c[1], c[2]])).toEqual([['2026-03-01', '2026-03-15'], ['2026-02-01', '2026-02-15']]);
  });

  it('reads no month before the first order, and refuses one outside the range', async () => {
    const { service, period } = setup();
    const answer = await service.read('s', { month: '2026-02' });
    expect(period).toHaveBeenCalledTimes(1);
    expect(answer.lines[0]).toMatchObject({ previous: null, previousState: 'NONE' });
    for (const month of ['2026-01', '2026-04']) await expect(service.read('s', { month })).rejects.toMatchObject({ statusCode: 400, code: 'PROFIT_AND_LOSS_BAD_MONTH' });
    expect((await setup(true, null).service.read('s', {})).firstMonth).toBe('2026-03');
  });
});

describe('the detail of a group', () => {
  it('says what is known of a cost that could only partly be converted', async () => {
    const period = vi.fn().mockResolvedValue({ total: statement([order()]), days: [day()], moneyOrders: [order()], truncated: false, noAdChannels: false, connectedChannels: [], withoutTax: false });
    const item = (id: string, amount: number | null, knownAmount: number) => ({ id, name: id, amount, knownAmount, days: 31 });
    const service = new ProfitAndLossService(
      { period, defaultBasis: async () => 'ORDER_PLACED' } as never,
      { groups: async () => [], groupItems: async () => [item('a', null, 40), item('b', null, 0), item('c', 5, 5)] },
      { cashOnly: async () => null },
      { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }), firstOrderAt: async () => null } as never,
      { isEnabledOrThrow: async () => true },
      async () => ({ discountNet: false, withoutTax: false }),
      () => new Date('2026-03-15T12:00:00Z'),
      undefined,
      { inForce: async () => new Map() },
    );
    const answer = await service.detail('s', 'expense:g', {});
    expect(answer.total).toBeNull();
    expect(Object.fromEntries(answer.rows.map((r) => [r.id, [r.amount, r.state, r.knownAmount]]))).toEqual({ a: [null, 'PARTIAL', 40], b: [null, 'UNKNOWN', undefined], c: [5, 'KNOWN', undefined] });
  });
});

describe('the detail of a line', () => {
  const orders = [
    order({ date: '2026-03-02', shippingSource: 'COURIER', paymentFeesEstimated: known(10) }),
    order({ date: '2026-03-09', cogsCustom: known(25), otherCosts: { PACKAGING: 20, HANDLING: 5 } }),
  ];
  const days = [day({ date: '2026-03-02' }), day({ date: '2026-03-09', returnLoss: 70 })];
  const built = buildMoneyStatement({ from: '2026-03-01', to: '2026-03-31', groupBy: 'month', orders, days, noAdChannels: false, connectedChannels: ['META', 'TIKTOK'] });
  const daily = buildMoneyStatement({ from: '2026-03-01', to: '2026-03-31', groupBy: 'day', orders, days, noAdChannels: false, connectedChannels: ['META', 'TIKTOK'] });
  const detail = (key: string) => profitAndLossDetail(key, { total: built.total, days: daily.buckets, orders })!;

  it('has rows that add up to the line, for every line that is not a total or an expense', () => {
    const lines = byKey(input({ total: built.total }));
    for (const key of ['grossSales', 'discounts', 'refunds', 'productCosts', 'shippingCharged', 'shippingCost', 'paymentFees', 'returnLosses', 'otherOrderCosts', 'ads:META', 'ads:TIKTOK'])
      expect([key, detail(key).rows.reduce((sum, row) => sum + row.amount!, 0)]).toEqual([key, lines.get(key)!.amount]);
    expect(detail('grossSales').rows.map((r) => r.id)).toEqual(['2026-03-02', '2026-03-09']);
    expect(detail('shippingCost')).toMatchObject({ by: 'source', rows: [{ id: 'COURIER' }, { id: 'MERCHANT_RULE' }] });
    expect(profitAndLossDetail('netProfit', { total: built.total, days: daily.buckets, orders })).toBeNull();
  });

  it('keeps at most 100 rows, the largest first, and the rest as Other', () => {
    const rows = capDetail(Array.from({ length: 130 }, (_, i) => ({ id: `e${i}`, label: `e${i}`, amount: i + 1, state: 'KNOWN' as const })));
    expect(rows).toHaveLength(100);
    expect(rows[0]).toMatchObject({ id: 'e129', amount: 130 });
    expect(rows[99]).toMatchObject({ id: 'other', amount: (31 * 32) / 2 });
    expect(rows.reduce((sum, r) => sum + r.amount!, 0)).toBe((130 * 131) / 2);
  });
});

describe('the detail of a line, the hard cases', () => {
  const total = (orders: OrderMoney[]) => buildMoneyStatement({ from: '2026-03-01', to: '2026-03-31', groupBy: 'month', orders, days: [day()], noAdChannels: false, connectedChannels: ['META'] }).total;

  it('keeps what was estimated when a fee of another order is not known', () => {
    const orders = [order({ paymentFeesEstimated: known(50) }), order({ paymentFeesEstimated: { amount: 0, known: 0, total: 1 } })];
    const rows = profitAndLossDetail('paymentFees', { total: total(orders), days: [], orders })!.rows;
    expect(rows.filter((r) => r.id !== 'actual')).toEqual([
      { id: 'estimated', label: 'Estimated by your rules', amount: 50, state: 'KNOWN' },
      { id: 'unknown', label: 'Not known', amount: null, state: 'UNKNOWN' },
    ]);
  });

  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])('has no detail for the key %s', (key) => {
    expect(profitAndLossDetail(key, { total: total([order()]), days: [{ from: '2026-03-01', statement: total([order()]) } as never], orders: [order()] })).toBeNull();
  });

  it('names the Shopify shipping charge', () => {
    const orders = [order({ shippingSource: 'SHOPIFY_SHIPPING_CHARGE' })];
    expect(profitAndLossDetail('shippingCost', { total: total(orders), days: [], orders })!.rows[0]!.label).toBe('Shopify shipping charge');
  });

  it('offers no detail on a group that only had money the month before', () => {
    const lines = compareProfitAndLoss(profitAndLossFigures(input({ groups: [] })), profitAndLossFigures(input({ groups: [group('Rent', 4_000)] })));
    expect(lines.find((l) => l.key === 'expense:Rent')!.hasDetail).toBe(false);
  });
});
