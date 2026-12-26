import { describe, expect, it, vi } from 'vitest';

import type { CashShipment } from '../../../src/modules/business-performance/cash-orders.js';
import { isDirectPayment, payoutParties, readFrom, supplierDebts, unpaidByCustomers, type OwedOrderRow, type PayoutContext } from '../../../src/modules/business-performance/who-owes-what.js';
import { owedOrdersQuerySchema, paidUpToSchema, WhoOwesWhatService } from '../../../src/modules/business-performance/who-owes-what.service.js';

const TODAY = '2026-03-20';
let next = 0;
const at = (day: string) => new Date(`${day}T10:00:00Z`);
const parcel = (over: Partial<CashShipment> = {}): CashShipment => ({
  shipmentId: `s${next++}`, provider: 'BOSTA', kind: 'FORWARD', status: 'DELIVERED', statusOccurredAt: at('2026-03-15'), successorShipmentId: null, superseded: false,
  everDelivered: true, deliveredAt: null, codAmount: 500, currencyCode: 'EGP', shippingFee: 30, codFee: 5, ...over,
});
const row = (over: Partial<OwedOrderRow> = {}): OwedOrderRow => ({
  orderId: `o${next++}`, name: '#1', isB2B: false, createdAt: at('2026-03-12'), financialStatus: 'PENDING', total: 500, refunds: [], gatewayKeys: ['cash_on_delivery'],
  gatewayNames: { paymob: 'Paymob', kashier: 'Kashier', cash_on_delivery: 'Cash on Delivery (COD)' }, shipments: [], ...over,
});
const delivered = (day: string, over: Partial<CashShipment> = {}) => row({ createdAt: at('2026-02-20'), shipments: [parcel({ statusOccurredAt: at(day), ...over })] });
const card = (day: string, over: Partial<OwedOrderRow> = {}) => row({ createdAt: at(day), financialStatus: 'PAID', gatewayKeys: ['paymob'], ...over });
const context = (over: Partial<PayoutContext> = {}): PayoutContext => ({
  today: TODAY, currency: 'EGP', timeZone: 'Africa/Cairo', unit: 100, courier: { name: 'Bosta', connectedSince: at('2026-01-01') }, paidThroughGateway: new Set(),
  delays: { cod: 7, card: 3 }, paidUpTo: new Map(), truncated: false, ...over,
});
const parties = (rows: OwedOrderRow[], over: Partial<PayoutContext> = {}) => payoutParties(rows, context(over)).parties;
const one = (rows: OwedOrderRow[], over: Partial<PayoutContext> = {}) => parties(rows, over)[0]!;

describe('money at the courier', () => {
  it('by the usual payout days: owed until the payout day, that day included', () => {
    const party = one([delivered('2026-03-12'), delivered('2026-03-13'), delivered('2026-03-19')]);
    expect(party).toMatchObject({ key: 'cod', kind: 'COURIER', name: 'Bosta', basis: 'PAYOUT_DAYS', amount: 1000, orders: 2, late: null, reason: null, assumed: false });
    expect(party.expected).toEqual([{ date: '2026-03-20', amount: 500 }, { date: '2026-03-26', amount: 500 }]);
  });

  it('by "paid up to": everything delivered after that day, and what is past its payout day is late', () => {
    const party = one([delivered('2026-03-09'), delivered('2026-03-10'), delivered('2026-03-12'), delivered('2026-03-19')], { paidUpTo: new Map([['cod', '2026-03-09']]) });
    expect(party).toMatchObject({ basis: 'PAID_UP_TO', paidUpTo: '2026-03-09', amount: 1500, late: { amount: 1000, orders: 2 } });
    // Without payout days nobody can say what is late.
    expect(one([delivered('2026-03-10')], { paidUpTo: new Map([['cod', '2026-03-09']]), delays: { cod: null, card: null } })).toMatchObject({ amount: 500, late: null, expected: [] });
  });

  it('without payout days and without a "paid up to" day the amount is Unknown, never 0', () => {
    expect(one([delivered('2026-03-19')], { delays: { cod: null, card: null } })).toMatchObject({ basis: null, amount: null, reason: 'PAYOUT_DAYS_NOT_SET' });
  });

  it('cash not collected yet is apart, and a refused parcel owes nothing', () => {
    const party = one([
      delivered('2026-03-19'),
      row({ shipments: [parcel({ status: 'IN_TRANSIT', everDelivered: false, codAmount: 300 })] }),
      row({ shipments: [parcel({ status: 'RETURNED', everDelivered: false })] }),
      row(),
      row({ createdAt: at('2026-01-05') }),
    ]);
    expect(party).toMatchObject({ amount: 500, orders: 1, notCollectedYet: { amount: 800, orders: 2 } });
  });

  it('delivered on a day nobody knows makes the amount Unknown, with the known part', () => {
    const party = one([delivered('2026-03-19'), row({ shipments: [parcel({ statusOccurredAt: null })] })]);
    expect(party).toMatchObject({ amount: null, knownAmount: 500, unknownOrders: 1, reason: 'ORDER_AMOUNT_UNKNOWN' });
  });

  it('without a courier orders are assumed delivered on their own day', () => {
    expect(one([row({ createdAt: at('2026-03-19') }), row({ createdAt: at('2026-03-01') })], { courier: null })).toMatchObject({ name: 'Cash on delivery', assumed: true, amount: 500, notCollectedYet: null });
  });

  it('too many orders, or a "paid up to" day from long ago, gives no total', () => {
    expect(one([delivered('2026-03-19')], { truncated: true })).toMatchObject({ amount: null, reason: 'TOO_MANY_ORDERS' });
    expect(one([delivered('2026-03-19')], { paidUpTo: new Map([['cod', '2025-01-01']]) })).toMatchObject({ amount: null, knownAmount: 500, reason: 'PAID_UP_TO_TOO_OLD' });
  });
});

describe('money at payment companies', () => {
  it('one line per company, less refunds, and only what was paid', () => {
    const found = parties([
      card('2026-03-18'), card('2026-03-19', { total: 400, refunds: [{ amount: 100, currency: 'EGP' }], financialStatus: 'PARTIALLY_REFUNDED' }), card('2026-03-10'),
      card('2026-03-19', { gatewayKeys: ['kashier'] }), card('2026-03-19', { financialStatus: 'PENDING' }), card('2026-03-19', { total: 0, refunds: [{ amount: 500, currency: 'EGP' }], financialStatus: 'REFUNDED' }),
    ]);
    expect(found.map((p) => [p.name, p.amount, p.orders])).toEqual([['Paymob', 900, 2], ['Kashier', 500, 1]]);
  });

  it('each company has its own "paid up to" day', () => {
    const found = parties([card('2026-03-10'), card('2026-03-19', { gatewayKeys: ['kashier'] })], { paidUpTo: new Map([['paymob', '2026-03-05']]) });
    expect(found.find((p) => p.key === 'paymob')).toMatchObject({ amount: 500, late: { amount: 500 } });
    expect(found.find((p) => p.key === 'kashier')).toMatchObject({ basis: 'PAYOUT_DAYS', late: null });
  });

  it('a transfer straight to the merchant is at no company; a gift card beside a company makes the amount Unknown', () => {
    expect(parties([card('2026-03-19', { gatewayKeys: ['bank_transfer'] })])).toEqual([]);
    expect(one([card('2026-03-19', { gatewayKeys: ['paymob', 'gift_card'] })])).toMatchObject({ key: 'paymob', amount: null, unknownOrders: 1 });
    expect(['manual', 'instapay', 'bank_deposit', 'gift_card'].every(isDirectPayment)).toBe(true);
    expect(['paymob_bank_transfer', 'bank_misr', 'shopify_payments', 'vodafone_cash'].some(isDirectPayment)).toBe(false);
  });

  it('counts recent orders that do not say how or through whom they were paid', () => {
    const rows = [card('2026-03-19', { gatewayKeys: ['paymob', 'kashier'] }), card('2026-03-19', { gatewayKeys: [] }), card('2026-03-19', { gatewayKeys: ['paymob', 'cash_on_delivery'] }), card('2026-01-19', { gatewayKeys: [] })];
    expect(payoutParties(rows, context())).toEqual({ parties: [], unclear: 3 });
  });
});

it('reads far enough back for each party, and never without end', () => {
  const none = { delays: { cod: 7, card: 3 }, paidUpTo: new Map<string, string>(), courier: true };
  expect(readFrom(TODAY, none)).toBe('2026-01-12');
  expect(readFrom(TODAY, { ...none, courier: false })).toBe('2026-01-19');
  expect(readFrom(TODAY, { ...none, paidUpTo: new Map([['paymob', '2025-12-20']]) })).toBe('2025-12-20');
  expect(readFrom(TODAY, { ...none, paidUpTo: new Map([['cod', '2020-01-01']]) })).toBe('2025-07-23');
});

describe('customers who have not paid', () => {
  const unpaid = (over: Partial<OwedOrderRow>, paid: string[] = []) => unpaidByCustomers([row({ gatewayKeys: ['bank_transfer'], ...over })], { currency: 'EGP', timeZone: 'Africa/Cairo', paidThroughGateway: new Set(paid) }).map((o) => [o.state, o.amount]);
  it('a transfer that did not come, a payment in part, a card only authorised', () => {
    expect(unpaid({})).toEqual([['UNPAID', 500]]);
    expect(unpaid({ financialStatus: 'PARTIALLY_PAID' })).toEqual([['PAID_IN_PART', null]]);
    expect(unpaid({ financialStatus: 'AUTHORIZED', gatewayKeys: ['paymob'] })).toEqual([['AUTHORISED', 500]]);
  });
  it('not cash on delivery, not an order that does not say how, unless it is a company order', () => {
    expect(unpaid({ gatewayKeys: ['cash_on_delivery'] })).toEqual([]);
    expect(unpaid({ gatewayKeys: [] })).toEqual([]);
    expect(unpaid({ gatewayKeys: [], isB2B: true })).toEqual([['UNPAID', 500]]);
  });
  it('not when the company reports it paid, or the parcel came back', () => {
    expect(unpaid({ orderId: 'paid' }, ['paid'])).toEqual([]);
    expect(unpaid({ shipments: [parcel({ status: 'RETURNED', codAmount: 0 })] })).toEqual([]);
    expect(unpaid({ financialStatus: 'PAID' })).toEqual([]);
  });
});

it('supplier bills: one line per supplier, late ones apart, Unknown when payments were never entered', () => {
  const bill = (amount: number | null, dueDate: string | null, late = false) => ({ purchaseId: 'p', label: 'BALANCE', dueDate, amount, late });
  const found = supplierDebts([{ name: 'Nile', bill: bill(100, null) }, { name: 'nile ', bill: bill(50, '2026-03-01', true) }, { name: null, bill: null }, { name: 'Delta', bill: bill(null, '2026-04-01') }], 100);
  expect(found.map(({ bills, ...s }) => [s, bills.length])).toEqual([
    [{ name: 'Nile', amount: 150, knownAmount: 150, lateAmount: 50, purchasesWithoutPayments: 0 }, 2],
    [{ name: null, amount: null, knownAmount: 0, lateAmount: 0, purchasesWithoutPayments: 1 }, 0],
    [{ name: 'Delta', amount: null, knownAmount: 0, lateAmount: 0, purchasesWithoutPayments: 0 }, 1],
  ]);
  expect(found[0]!.bills[0]!.dueDate).toBe('2026-03-01');
});

describe('the answer', () => {
  const purchase = (over = {}) => ({ id: 'p1', supplierName: 'Nile', status: 'ORDERED', currencyCode: 'EGP', paymentsDeclined: false, lines: [{ units: 1, unitCost: 900 }], payments: [{ label: 'BALANCE', dueDate: '2026-03-18', amount: 900, paidDate: null }], ...over });
  const make = (over: { rows?: OwedOrderRow[]; unpaid?: OwedOrderRow[]; purchases?: unknown[]; on?: boolean; late?: number | null; feeTotal?: number | null; expensesOn?: boolean } = {}) => {
    const rows = over.rows ?? [delivered('2026-03-19'), card('2026-03-19', { orderId: 'card1' })];
    const save = vi.fn(async () => undefined);
    const rangeRows = vi.fn(async () => ({ rows: [{ orderId: 'card1', total: over.feeTotal === undefined ? 15 : over.feeTotal }], truncated: false }));
    const service = new WhoOwesWhatService(
      { orders: async () => ({ rows, truncated: false }), notPaid: async () => ({ rows: over.unpaid ?? [], truncated: false }), paidThroughGateway: async () => new Set() } as never,
      { paidUpTo: async () => new Map(), hasGateway: async (_s: string, key: string) => key === 'paymob' || key === 'bank_transfer', save },
      { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }), courierConnection: async () => ({ createdAt: at('2026-01-01') }) } as never,
      { settings: async () => ({ codPayoutDelayDays: 7, cardPayoutDelayDays: 3, lowCashLevel: null }) }, { rangeRows } as never,
      { outstanding: async () => over.purchases ?? [purchase()] } as never,
      { enabled: async () => over.expensesOn ?? true, payments: async () => ({ items: over.late === undefined ? [] : [{ expenseId: 'e', periodStart: '2026-03-01', name: 'Rent', date: '2026-03-01', planned: { storeAmount: over.late } }], pagination: { total: over.late === undefined ? 0 : 1 } }) } as never,
      { isEnabledOrThrow: async () => over.on ?? true }, async (amount, from) => (from === 'USD' ? amount * 50 : null), () => at(TODAY),
    );
    return { service, save, rangeRows };
  };

  it('adds up both sides and the fees that are taken off', async () => {
    const answer = await make({ unpaid: [row({ gatewayKeys: ['bank_transfer'], total: 250 })], late: 40 }).service.read('s');
    expect(answer.totals).toEqual({ owedToYou: { amount: 1250, knownAmount: 1250 }, youOwe: { amount: 940, knownAmount: 940 }, net: 310 });
    expect(answer.owedToYou.payouts.map((p) => [p.key, p.fees, p.amountAfterFees])).toEqual([['cod', { amount: 35, knownAmount: 35, unknownOrders: 0 }, 465], ['paymob', { amount: 15, knownAmount: 15, unknownOrders: 0 }, 485]]);
    expect(answer.owedToYou.payouts[0]).not.toHaveProperty('rows');
    expect(answer.youOwe.suppliers[0]).toMatchObject({ name: 'Nile', amount: 900, lateAmount: 900 });
  });

  it('one Unknown part makes the total Unknown and keeps what is known', async () => {
    const answer = await make({ unpaid: [row({ gatewayKeys: ['bank_transfer'], financialStatus: 'PARTIALLY_PAID' })], late: null, feeTotal: null }).service.read('s');
    expect(answer.totals).toEqual({ owedToYou: { amount: null, knownAmount: 1000 }, youOwe: { amount: null, knownAmount: 900 }, net: null });
    expect(answer.owedToYou.payouts[1]).toMatchObject({ amount: 500, fees: { amount: null, unknownOrders: 1 }, amountAfterFees: null });
  });

  it('a planned purchase is owed to nobody; another currency is converted or Unknown', async () => {
    const purchases = [purchase({ status: 'PLANNED' }), purchase({ currencyCode: 'USD', payments: [{ label: 'BALANCE', dueDate: null, amount: 2, paidDate: null }] }), purchase({ supplierName: 'Delta', payments: [] })];
    const { youOwe } = await make({ purchases }).service.read('s');
    expect(youOwe.plannedPurchases).toBe(1);
    expect(youOwe.suppliers).toMatchObject([{ name: 'Nile', amount: 100, lateAmount: 0 }, { name: 'Delta', amount: null, purchasesWithoutPayments: 1 }]);
  });

  it('does not read card fees when no company owes anything, nor expenses when they are off', async () => {
    const { service, rangeRows } = make({ rows: [], expensesOn: false, late: 40 });
    expect((await service.read('s')).youOwe.expenses).toEqual({ amount: 0, knownAmount: 0, payments: 0, items: [] });
    expect(rangeRows).not.toHaveBeenCalled();
  });

  it('lists the orders behind one party, late ones first, in pages', async () => {
    const { service } = make({ rows: [delivered('2026-03-19'), delivered('2026-03-14'), row({ shipments: [parcel({ status: 'IN_TRANSIT', everDelivered: false })] })] });
    const page = await service.ordersOf('s', owedOrdersQuerySchema.parse({ party: 'cod', limit: 2 }));
    expect(page.items.map((o) => [o.date, o.state, o.expectedOn])).toEqual([['2026-03-14', 'EXPECTED', '2026-03-21'], ['2026-03-19', 'EXPECTED', '2026-03-26']]);
    expect(page.pagination).toEqual({ page: 1, limit: 2, total: 3, pages: 2 });
    expect((await service.ordersOf('s', { party: 'customers', page: 1, limit: 50 })).items).toEqual([]);
    await expect(service.ordersOf('s', { party: 'kashier', page: 1, limit: 50 })).rejects.toMatchObject({ statusCode: 404 });
  });

  it('saves "paid up to" only for a day that has been and a company the store uses', async () => {
    const { service, save } = make();
    await expect(service.markPaidUpTo('s', 'u', { party: 'cod', paidUpTo: '2026-03-21' })).rejects.toMatchObject({ code: 'PAID_UP_TO_IN_FUTURE' });
    for (const party of ['stripe', 'bank_transfer']) await expect(service.markPaidUpTo('s', 'u', { party, paidUpTo: null })).rejects.toMatchObject({ code: 'OWED_PARTY_NOT_FOUND' });
    expect(save).not.toHaveBeenCalled();
    await service.markPaidUpTo('s', 'u', { party: 'cod', paidUpTo: TODAY });
    await service.markPaidUpTo('s', 'u', { party: 'paymob', paidUpTo: null });
    expect(save.mock.calls).toEqual([['s', 'u', 'cod', TODAY], ['s', 'u', 'paymob', null]]);
    expect(paidUpToSchema.safeParse({ party: 'cod', paidUpTo: '2026-02-30' }).success).toBe(false);
  });

  it('answers 404 while it is switched off', async () => {
    const { service } = make({ on: false });
    await expect(service.read('s')).rejects.toMatchObject({ code: 'WHO_OWES_WHAT_NOT_ENABLED' });
    await expect(service.markPaidUpTo('s', null, { party: 'cod', paidUpTo: TODAY })).rejects.toMatchObject({ code: 'WHO_OWES_WHAT_NOT_ENABLED' });
  });
});
