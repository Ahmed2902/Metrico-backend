import { describe, expect, it } from 'vitest';

import { automaticRows, expenseRows, oldCostRows, packagingWarnings, sortRows, stockLossRows, stockName, stockRow, totalsOf, type CostItem, type CostRow } from '../../../src/modules/business-performance/costs-and-expenses.js';
import { buildMoneyStatement } from '../../../src/modules/business-performance/money-statement.js';

type Due = Parameters<typeof expenseRows>[0][number];
const TODAY = '2026-03-10';
const money = (amount: number | null) => ({ amount: amount ?? 0, currency: 'EGP', storeAmount: amount, reason: amount === null ? 'NO_RATE' : null });
const payment = (id: string, date: string, amount: number | null, status: string, over: object = {}) => ({ expense: { id }, payment: { date, periodStart: `${date.slice(0, 7)}-01` }, status, paidAssumed: false, planned: money(amount), paid: null, toPay: money(amount), ...over });
const due = (id: string, payments: object[], over: object = {}, group: object | null = { name: 'Software', starterKey: 'SOFTWARE', category: 'OPERATIONS' }) =>
  ({ expense: { id, name: id, kind: 'EXPENSE', repeat: 'MONTHLY', notes: null, paidTo: null, vatPercent: null, vatOnTop: false, salaryId: null, salaryPart: null, versions: [], ...over }, group, payments }) as unknown as Due;
const item = (id: string, amount: number | null, over: Partial<CostItem> = {}): [string, CostItem] => [id, { id, name: id, amount, knownAmount: amount ?? 0, kind: 'FIXED', category: 'OPERATIONS', when: '2026-03', notes: null, old: false, ...over }];

describe('expenses and salaries in the list', () => {
  it('keeps the money of the month apart from what it costs in profit', () => {
    const [row] = expenseRows([due('hosting', [payment('hosting', '2026-03-05', 1200, 'PAID')], { repeat: 'YEARLY', notes: 'The plan for a year' })], new Map([item('hosting', 100)]), 100);
    expect(row).toMatchObject({ kind: 'SOFTWARE', source: 'EXPENSE', repeat: 'YEARLY', details: 'The plan for a year', amount: 1200, inProfit: { amount: 100 }, month: { total: 1200, paid: 1200, stillToPay: 0 } });
    // The month after there is no payment, and still a share of the cost.
    expect(expenseRows([due('hosting', [], { repeat: 'YEARLY' })], new Map([item('hosting', 100)]), 100)[0]).toMatchObject({ amount: 100, month: { total: 0 }, date: null });
    expect(expenseRows([due('hosting', [], { repeat: 'YEARLY' })], new Map(), 100)).toEqual([]);
  });

  it('puts the parts of one salary in one row', () => {
    const salary = { salaryId: 's1', vatPercent: 0 };
    const rows = expenseRows([
      due('tax', [payment('tax', '2026-03-15', 300, 'UPCOMING')], { ...salary, salaryPart: 'INCOME_TAX' }),
      due('Sara', [payment('Sara', '2026-03-01', 4000, 'PAID')], { ...salary, salaryPart: 'PAY' }),
    ], new Map([item('tax', 300), item('Sara', 4000)]), 100);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: 'salary:s1', id: 's1', kind: 'SALARY', name: 'Sara', amount: 4300, inProfit: { amount: 4300 }, month: { paid: 4000, stillToPay: 300, late: 0 }, vat: null, vatSaid: true });
    expect(rows[0]!.payments.map((p) => p.part)).toEqual(['PAY', 'INCOME_TAX']);
  });

  it('shows the VAT of a bill, and does not know an amount without an exchange rate', () => {
    const inside = expenseRows([due('rent', [payment('rent', '2026-03-01', 114, 'PAID')], { vatPercent: 14 }, { name: 'Rent', starterKey: 'RENT', category: 'OPERATIONS' })], new Map(), 100)[0];
    expect(inside).toMatchObject({ kind: 'RENT', amount: 114, vat: { amount: 14, percent: 14, onTop: false } });
    const onTop = expenseRows([due('app', [payment('app', '2026-03-01', 100, 'PAID', { toPay: money(114) })], { vatPercent: 14, vatOnTop: true })], new Map(), 100)[0];
    expect(onTop).toMatchObject({ amount: 114, vat: { amount: 14, onTop: true } });
    const unknown = expenseRows([due('usd', [payment('usd', '2026-03-01', null, 'PAID'), payment('usd', '2026-03-08', 50, 'PAID')])], new Map([item('usd', null)]), 100)[0];
    expect(unknown).toMatchObject({ amount: null, knownAmount: 50, state: 'PARTIAL', inProfit: { amount: null }, month: { total: null, notConverted: 1 } });
  });

  it('puts a loan apart, and a group of the merchant under its category', () => {
    const rows = expenseRows([
      due('loan', [payment('loan', '2026-03-01', 10, 'PAID')], { kind: 'CASH_ONLY' }, null),
      due('influencer', [payment('influencer', '2026-03-01', 10, 'SKIPPED')], {}, { name: 'Influencers', starterKey: null, category: 'MARKETING' }),
      due('cleaning', [payment('cleaning', '2026-03-01', 10, 'PAID')], {}, { name: 'Cleaning', starterKey: null, category: 'OPERATIONS' }),
    ], new Map(), 100);
    expect(rows.map((r) => [r.kind, r.group, r.month!.total])).toEqual([['NOT_A_COST', null, 10], ['MARKETING', 'Influencers', 0], ['OTHER', 'Cleaning', 10]]);
  });

  it('keeps costs from before expenses, without payments', () => {
    expect(oldCostRows([item('new', 5)[1], item('old', 90, { old: true, notes: 'Since 2024' })[1]])).toEqual([expect.objectContaining({ source: 'OLD_COST', id: 'old', repeat: 'MONTHLY', amount: 90, details: 'Since 2024', month: null })]);
  });
});

describe('a stock order in the list', () => {
  const purchase = (over: object = {}) =>
    ({ id: 'p1', supplierName: 'Cairo Denim', status: 'ORDERED', orderDate: '2026-02-20', expectedArrivalDate: null, receivedDate: null, notes: '20 of each size', vatAmount: null, currencyCode: 'EGP',
      lines: [{ variantId: null, title: 'Striped jeans', units: 60, unitCost: 100 }],
      payments: [{ id: 'a', label: 'DEPOSIT', dueDate: '2026-02-20', amount: 1800, paidDate: '2026-02-20' }, { id: 'b', label: 'BALANCE', dueDate: '2026-03-12', amount: 4200, paidDate: null }], ...over }) as never;
  const march = { from: '2026-03-01', to: '2026-03-31', late: true };
  const same = async (amount: number) => amount;

  it('says what was bought, in full, with only the payments of the month', async () => {
    const row = await stockRow(purchase(), march, TODAY, 100, same);
    expect(row).toMatchObject({ kind: 'STOCK', name: '60 × Striped jeans', details: '20 of each size', paidTo: 'Cairo Denim', amount: 6000, inProfit: { amount: 0 }, month: { total: 4200, paid: 0, stillToPay: 4200 }, stock: { units: 60, lines: [{ lineCost: 6000 }] } });
    expect(row.payments).toEqual([expect.objectContaining({ paymentId: 'b', part: 'BALANCE', status: 'DUE_SOON' })]);
  });

  it('keeps an older payment that is still late in the current month only', async () => {
    const late = purchase({ payments: [{ id: 'b', label: 'BALANCE', dueDate: '2026-02-25', amount: 4200, paidDate: null }] });
    expect((await stockRow(late, march, TODAY, 100, same)).month).toMatchObject({ stillToPay: 4200, late: 4200 });
    expect((await stockRow(late, { ...march, late: false }, TODAY, 100, same)).payments).toEqual([]);
  });

  it('does not count a plan, a cancelled balance or an unknown cost', async () => {
    const planned = await stockRow(purchase({ status: 'PLANNED' }), march, TODAY, 100, same);
    expect(planned.month).toMatchObject({ total: 0, stillToPay: 0 });
    expect(totalsOf([planned])).toMatchObject({ planned: 4200, bills: { total: 0 } });
    expect((await stockRow(purchase({ status: 'CANCELLED' }), march, TODAY, 100, same)).payments).toEqual([]);
    const unknown = await stockRow(purchase({ lines: [{ variantId: null, title: 'A', units: 2, unitCost: 5 }, { variantId: null, title: 'B', units: 1, unitCost: null }] }), march, TODAY, 100, same);
    expect(unknown).toMatchObject({ name: '2 × A and 1 more', amount: null, knownAmount: 10, state: 'PARTIAL' });
    expect((await stockRow(purchase(), march, TODAY, 100, async () => null))).toMatchObject({ amount: null, state: 'UNKNOWN', month: { total: null, notConverted: 1 } });
    expect(stockName([])).toBe('Stock order');
  });
});

describe('lost or damaged stock, and packaging in the wrong place', () => {
  const row = (over: Partial<CostRow>) => ({ key: 'k', kind: 'OTHER', source: 'EXPENSE', name: 'Boxes', inProfit: { amount: 50, knownAmount: 50 }, stock: null, ...over }) as CostRow;
  const boxes = row({ key: 'stock:1', kind: 'STOCK', source: 'STOCK_ORDER', name: '100 × Printed boxes', inProfit: { amount: 0, knownAmount: 0 }, stock: { status: 'RECEIVED', lines: [{ variantId: null, title: 'Printed boxes' }] } as never });

  it('a loss is a cost of its day without a payment', () => {
    const [, loss] = item('l1', 240, { name: '2 × Shirt, damaged', kind: 'ONE_OFF', category: 'STOCK_LOSS', when: '2026-03-05', notes: 'Rain' });
    expect(stockLossRows([loss, item('rent', 5)[1]])).toEqual([expect.objectContaining({ key: 'loss:l1', kind: 'STOCK_LOSS', source: 'STOCK_LOSS', id: 'l1', date: '2026-03-05', details: 'Rain', amount: 240, inProfit: { amount: 240, knownAmount: 240 }, month: null, payments: [] })]);
  });

  it('warns when packaging is a cost of each order and an expense', () => {
    expect(packagingWarnings([row({}), row({ key: 'rent', name: 'Rent' }), row({ key: 'loan', kind: 'NOT_A_COST' })], ['Gift box', 'Embroidery'])).toEqual([{ key: 'PACKAGING_COUNTED_TWICE', items: ['Gift box'], rows: [{ key: 'k', name: 'Boxes' }] }]);
    expect(packagingWarnings([row({ key: 'rent', name: 'Packing team' })], ['Gift box'])).toEqual([]);
    expect(packagingWarnings([boxes], ['Gift box'])).toEqual([]);
  });

  it('warns when boxes were bought as stock and are in no cost', () => {
    expect(packagingWarnings([boxes], ['Embroidery'])).toEqual([{ key: 'PACKAGING_NOT_IN_PROFIT', items: [], rows: [{ key: 'stock:1', name: '100 × Printed boxes' }] }]);
    expect(packagingWarnings([boxes, row({})], [])).toEqual([]);
    expect(packagingWarnings([row({ ...boxes, stock: { ...boxes.stock!, lines: [{ variantId: 'v', title: 'Gift box' }] as never } })], [])).toEqual([]);
  });
});

describe('what Metrico works out itself, and the totals', () => {
  const day = { date: '2026-03-01', adSpend: [{ provider: 'META' as const, amount: 100, unavailable: 0 }], fixed: 0, oneOff: 0, returnLoss: 0, returnLossPending: 0, fixedUnavailable: 0, oneOffUnavailable: 0, returnLossUnknown: 0 };
  const cost = new Map([['META', 14]]);
  const { total } = buildMoneyStatement({ from: '2026-03-01', to: '2026-03-31', groupBy: 'month', orders: [], days: [day], connectedChannels: ['META'], noAdChannels: false, adVat: cost } as never);

  it('adds the VAT to an ad bill, and counts it as a cost only for a business that does not get it back', () => {
    expect(automaticRows(total, { said: cost, cost }, [], 100)).toEqual([expect.objectContaining({ key: 'auto:ADS:META', name: 'Meta ads', amount: 114, inProfit: { amount: 114, knownAmount: 114 }, month: null, vat: { amount: 14, percent: 14, onTop: true } })]);
    expect(automaticRows(total, { said: cost, cost: null }, [], 100)[0]).toMatchObject({ amount: 114, inProfit: { amount: 100 } });
    expect(automaticRows(total, { said: new Map(), cost: null }, [], 100)[0]).toMatchObject({ amount: 100, vat: null, vatSaid: false });
  });

  it('puts late and due payments first, the automatic ones last, and adds up per kind', () => {
    const rows = expenseRows([
      due('paid', [payment('paid', '2026-03-09', 1, 'PAID')]), due('soon', [payment('soon', '2026-03-12', 2, 'DUE_SOON')]), due('late', [payment('late', '2026-03-01', 4, 'LATE')]),
    ], new Map([item('paid', 1), item('soon', 2), item('late', 4)]), 100);
    const all: CostRow[] = sortRows([...automaticRows(total, { said: cost, cost }, [], 100), ...rows]);
    expect(all.map((r) => r.name)).toEqual(['late', 'soon', 'paid', 'Meta ads']);
    const totals = totalsOf(all);
    expect(totals).toMatchObject({ inProfit: { amount: 121 }, bills: { total: 7, paid: 1, stillToPay: 6, late: 4 }, rows: 4 });
    expect(totals.byKind.map((k) => [k.kind, k.inProfit.amount])).toEqual([['SOFTWARE', 7], ['ADS', 114]]);
  });
});
