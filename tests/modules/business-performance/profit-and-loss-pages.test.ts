import { describe, expect, it, vi } from 'vitest';

import { buildMoneyStatement, type DayMoney, type OrderMoney } from '../../../src/modules/business-performance/money-statement.js';
import { orderTotals, profitAndLossMonths, profitAndLossOrder, selectOrders, type PnlOrder } from '../../../src/modules/business-performance/profit-and-loss-pages.js';
import { profitAndLossMonthsQuerySchema, profitAndLossOrdersQuerySchema, ProfitAndLossService } from '../../../src/modules/business-performance/profit-and-loss.service.js';
import { profitAndLossFigures, type PnlExpenseGroup } from '../../../src/modules/business-performance/profit-and-loss.js';

const known = (amount: number) => ({ amount, known: 1, total: 1 });
const nothing = { amount: 0, known: 0, total: 0 };
const unknown = { amount: 0, known: 0, total: 1 };
const money = (over: Partial<OrderMoney> = {}): OrderMoney => ({
  date: '2026-03-10', grossSales: known(100), discounts: known(8), refunds: known(6), shippingCharged: known(5), shippingCost: known(7), shippingSource: 'MERCHANT_RULE',
  cogsUnit: known(34), cogsCustom: nothing, paymentFeesActual: known(1), paymentFeesEstimated: nothing, codFee: nothing, otherCosts: { PACKAGING: 2 }, otherCostsUnknown: 0, otherCostsTotal: 1, ...over,
});
const day: DayMoney = { date: '2026-03-10', adSpend: [], fixed: 0, oneOff: 0, returnLoss: 0, returnLossPending: 0, fixedUnavailable: 0, oneOffUnavailable: 0, returnLossUnknown: 0 };
const statement = (orders: OrderMoney[], withoutTax = false, over: Partial<DayMoney> = {}) =>
  buildMoneyStatement({ from: '2026-03-01', to: '2026-03-31', groupBy: 'month', orders, days: [{ ...day, ...over }], noAdChannels: !over.adSpend, connectedChannels: over.adSpend ? ['META'] : [], withoutTax }).total;
const noGaps = { unitsWithoutCost: 0, unreadableLines: 0, refundsWithoutProduct: 0 };
const row = (orderId: string, m: OrderMoney, over: object = {}) => ({ orderId, date: m.date, money: m, returnLossUnknown: false, gaps: noGaps, ...over });
const group = (name: string, amount: number): PnlExpenseGroup => ({ id: name, name, category: 'OTHER', amount, knownAmount: amount, notConverted: 0 });
const figures = (total: ReturnType<typeof statement>, groups: PnlExpenseGroup[] = []) =>
  profitAndLossFigures({ month: '2026-03', to: '2026-03-31', total, groups, cashOnly: null, gaps: { unitsWithoutCost: 0, ordersWithoutFee: 0, ordersWithoutShippingCost: 0, returnedOrdersNotChecked: 0, refundsWithoutProduct: 0, unreadableLines: 0, ordersTaxNotRead: 0 }, truncated: false, adsBlocked: false, adChannels: null, pendingReturnLoss: 0 });

describe('every order of a month', () => {
  it('one order: its own net sales and profit', () => {
    expect(profitAndLossOrder(row('a', money())).amounts).toEqual({ grossSales: 100, discounts: 8, refunds: 6, netSales: 86, productCosts: 34, shippingCharged: 5, shippingCost: 7, paymentFees: 1, otherOrderCosts: 2, profit: 47 });
  });

  it('the orders add up to the lines of the statement, known or not, on 400 random months', () => {
    let seed = 325;
    const next = (max: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % max;
    const some = () => known(next(100_000) / 100);
    const maybe = () => (next(25) === 0 ? unknown : some());
    for (let run = 0; run < 400; run += 1) {
      const tax = next(2) === 0;
      const orders = Array.from({ length: next(5) }, () => money({
        grossSales: maybe(), discounts: some(), refunds: maybe(), cogsUnit: maybe(), cogsCustom: next(2) ? some() : nothing, shippingCharged: maybe(), shippingCost: maybe(),
        paymentFeesActual: some(), paymentFeesEstimated: next(4) === 0 ? unknown : nothing, otherCosts: { PACKAGING: next(1000) / 100 }, otherCostsUnknown: next(25) === 0 ? 1 : 0, otherCostsTotal: 2, ...(tax ? { taxInPrices: some(), taxCollected: some() } : {}),
      }));
      const lines = new Map(figures(statement(orders, tax)).map((l) => [l.key, l.amount]));
      const totals = orderTotals(orders.map((o, i) => profitAndLossOrder(row(String(i), o))));
      for (const [key, total] of Object.entries(totals)) {
        const line = lines.get(key === 'profit' ? 'profitBeforeAds' : key)!;
        if (line === null) expect([run, key, total]).toEqual([run, key, null]);
        else expect(total, `${run} ${key}`).toBeCloseTo(line, 4);
      }
    }
  });

  it('says what an order misses, and never calls its profit 0', () => {
    const order = (m: Partial<OrderMoney>, over: object = {}) => profitAndLossOrder(row('a', money(m), over));
    expect(order({ cogsUnit: unknown })).toMatchObject({ missing: ['PRODUCT_COST'], amounts: { netSales: 86, productCosts: null, profit: null } });
    expect(order({ shippingCost: unknown, paymentFeesEstimated: unknown, otherCostsUnknown: 1 }).missing).toEqual(['SHIPPING_COST', 'PAYMENT_FEE', 'OTHER_COST']);
    expect(order({ refunds: { amount: 6, known: 1, total: 2 } }, { gaps: { ...noGaps, refundsWithoutProduct: 1 } })).toMatchObject({ missing: ['REFUND_WITHOUT_PRODUCT'], amounts: { grossSales: 100, refunds: null, netSales: null } });
    expect(order({ grossSales: unknown, shippingCharged: unknown, taxInPrices: unknown, taxCollected: unknown }).missing).toEqual(['TAX_NOT_READ']);
    expect(order({ shippingCharged: unknown }).missing).toEqual(['SHIPPING_CHARGE']);
    // A return nobody checked holds back the month, not the order.
    expect(order({}, { returnLossUnknown: true })).toMatchObject({ missing: [], returnNotChecked: true, amounts: { profit: 47 } });
  });

  const list: PnlOrder[] = [
    profitAndLossOrder(row('a', money({ date: '2026-03-02', refunds: known(0) }))),
    profitAndLossOrder(row('b', money({ date: '2026-03-05', cogsUnit: known(200) }))),
    profitAndLossOrder(row('c', money({ date: '2026-03-03', cogsUnit: unknown, refunds: known(0) }))),
  ];
  const ids = (query: object) => selectOrders([...list], profitAndLossOrdersQuerySchema.parse(query)).map((o) => o.orderId).join('');
  it('filters and sorts; an order without the figure comes last both ways', () => {
    expect([ids({}), ids({ direction: 'asc' }), ids({ sort: 'profit' }), ids({ sort: 'profit', direction: 'asc' })]).toEqual(['bca', 'acb', 'abc', 'bac']);
    expect([ids({ show: 'missing' }), ids({ show: 'loss' }), ids({ show: 'refunded' })]).toEqual(['c', 'b', 'b']);
  });
});

describe('months beside each other', () => {
  it('adds the months up, gives each line as a share of net sales, and a group a month did not have was 0', () => {
    const lines = profitAndLossMonths([figures(statement([money()]), [group('Rent', 10)]), figures(statement([money(), money()], false, { adSpend: [{ provider: 'META', amount: 20, unavailable: 0 }] }), [group('Salaries', 30), group('Rent', 10)])]);
    const by = new Map(lines.map((l) => [l.key, l]));
    expect(by.get('netSales')).toMatchObject({ cells: [{ amount: 86, shareOfNetSales: 100 }, { amount: 172 }], total: { amount: 258, shareOfNetSales: 100 } });
    expect(by.get('expense:Salaries')).toMatchObject({ cells: [{ amount: 0, state: 'KNOWN' }, { amount: 30 }], total: { amount: 30 } });
    expect(by.get('ads:META')).toMatchObject({ cells: [{ amount: 0 }, { amount: 20 }] });
    expect(by.get('productCosts')!.total.shareOfNetSales).toBeCloseTo((102 / 258) * 100, 4);
    const keys = lines.map((l) => l.key);
    expect(keys.slice(keys.indexOf('profitBeforeAds'))).toEqual(['profitBeforeAds', 'ads:META', 'profitAfterAds', 'expense:Salaries', 'expense:Rent', 'netProfit']);
  });

  it('a month that is not known leaves the total Unknown and keeps the others', () => {
    const net = profitAndLossMonths([figures(statement([money({ cogsUnit: { amount: 1, known: 1, total: 2 } })])), figures(statement([money()]))]).find((l) => l.key === 'netProfit')!;
    expect(net).toMatchObject({ cells: [{ amount: null, shareOfNetSales: null }, { amount: 47 }], total: { amount: null, state: 'PARTIAL', shareOfNetSales: null } });
    expect(net.cells[0]!.missing.map((m) => m.code)).toEqual(['PRODUCT_COST']);
  });

  it('gives the known part of a month beside its Unknown amount, and never 0 for a month nothing is known of', () => {
    const read = (first: Partial<OrderMoney>, key: string) => profitAndLossMonths([figures(statement([money(first)])), figures(statement([money()]))]).find((l) => l.key === key)!;
    const net = read({ cogsUnit: { amount: 1, known: 1, total: 2 } }, 'netProfit');
    expect([net.cells.map((c) => [c.amount, c.knownAmount]), net.total.amount, net.total.knownAmount]).toEqual([[[null, 80], [47, 47]], null, 127]);
    const costs = read({ cogsUnit: unknown }, 'productCosts');
    expect([costs.cells.map((c) => [c.amount, c.knownAmount]), costs.total.amount, costs.total.knownAmount]).toEqual([[[null, null], [34, 34]], null, 34]);
    expect(profitAndLossMonths([figures(statement([money({ cogsUnit: unknown })]))]).find((l) => l.key === 'productCosts')!.total.knownAmount).toBeNull();
  });

  it('a month with no net sales has no shares', () => {
    expect(profitAndLossMonths([figures(statement([], false, { fixed: 10 }), [group('Rent', 10)])]).find((l) => l.key === 'netProfit')).toMatchObject({ cells: [{ amount: -10, shareOfNetSales: null }] });
  });
});

describe('the service', () => {
  const setup = (truncated = false) => {
    const period = vi.fn().mockResolvedValue({ total: statement([money()]), rows: [], quality: [], counts: { counted: 1, cancelled: 0, otherCurrency: 0 }, truncated: false, taxNotRead: 0, ads: { blocked: null }, adChannels: null, pendingReturnLoss: 0, shipping: { courierConnected: false } });
    const orderLevel = vi.fn().mockResolvedValue({ rows: ['a', 'b', 'c'].map((id) => row(id, money())), counts: { total: 4, cancelled: 1, otherCurrency: 0, counted: 3 }, shipping: { courierConnected: false }, truncated });
    const orderNames = vi.fn(async (_s: string, ids: string[]) => new Map(ids.map((id) => [id, `#${id}`])));
    const service = new ProfitAndLossService(
      { period, defaultBasis: async () => 'ORDER_PLACED', basisLevel: async (...range: unknown[]) => ({ level: await orderLevel(...range), delivered: null }) } as never, { groups: async () => [] } as never, { cashOnly: async () => null } as never,
      { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }), firstOrderAt: async () => new Date('2025-11-10T10:00:00Z'), orderNames } as never,
      { isEnabledOrThrow: async () => true }, async () => ({ discountNet: false, withoutTax: false }), () => new Date('2026-03-15T12:00:00Z'), undefined, { inForce: async () => new Map() },
    );
    return { service, period, orderNames };
  };
  const months = (query: object) => profitAndLossMonthsQuerySchema.parse(query);

  it('reads six months, starts at the first order, and says which month is not over', async () => {
    const { service, period } = setup();
    const answer = await service.months('s', months({}));
    expect(answer.months.map((m) => [m.month, m.complete])).toEqual([['2025-11', true], ['2025-12', true], ['2026-01', true], ['2026-02', true], ['2026-03', false]]);
    expect(period).toHaveBeenLastCalledWith('s', '2026-03-01', '2026-03-15', expect.anything());
    expect(answer.lines[0]!.cells).toHaveLength(5);
  });

  it('refuses more than twelve months, a range the wrong way round, and a month outside the store', async () => {
    const { service } = setup();
    await expect(service.months('s', months({ from: '2025-02', to: '2026-02' }))).rejects.toMatchObject({ statusCode: 400, code: 'PROFIT_AND_LOSS_TOO_MANY_MONTHS' });
    await expect(service.months('s', months({ from: '2026-03', to: '2026-02' }))).rejects.toMatchObject({ code: 'PROFIT_AND_LOSS_BAD_MONTH' });
    await expect(service.months('s', months({ to: '2026-04' }))).rejects.toMatchObject({ code: 'PROFIT_AND_LOSS_BAD_MONTH' });
  });

  it('pages the orders with names of that page only, and totals of the whole month', async () => {
    const { service, orderNames } = setup();
    const answer = await service.orders('s', profitAndLossOrdersQuerySchema.parse({ limit: '2', page: '2' }));
    expect(answer).toMatchObject({ pagination: { page: 2, total: 3, pages: 2 }, totals: { netSales: 258, profit: 141 }, orders: [{ orderId: 'c', name: '#c' }], counts: { counted: 3, cancelled: 1, missing: 0 } });
    expect(orderNames).toHaveBeenCalledWith('s', ['c']);
    expect(answer).not.toHaveProperty('all');
  });

  it('too many orders: no list and no totals, and no file', async () => {
    const { service } = setup(true);
    const query = profitAndLossOrdersQuerySchema.parse({});
    expect(await service.orders('s', query)).toMatchObject({ truncated: true, totals: null, orders: [] });
    await expect(service.allOrders('s', query)).rejects.toMatchObject({ statusCode: 413 });
  });
});
