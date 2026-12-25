import { describe, expect, it, vi } from 'vitest';

import { addDateDays } from '../../../src/lib/store-dates.js';
import { CashForecastService } from '../../../src/modules/business-performance/cash-forecast.service.js';
import type { CashOrderRow, CashShipment } from '../../../src/modules/business-performance/cash-orders.js';
import { spreadCharges } from '../../../src/modules/costs/operating-costs.js';

const TODAY = '2026-03-10';
const row = (date: string, over: Partial<CashOrderRow> = {}): CashOrderRow => ({ orderId: `o-${date}`, createdAt: new Date(`${date}T10:00:00Z`), financialStatus: 'PAID', total: 100, refunds: [], gatewayKeys: ['paymob'], shipments: [], ...over });
const daily = (over: Partial<CashOrderRow> = {}) => Array.from({ length: 28 }, (_, i) => row(addDateDays(TODAY, i - 28), over));
const payment = (over = {}) => ({ id: 'x', label: 'BALANCE', dueDate: '2026-03-18', amount: 300, paidDate: null, fromTerms: false, dueRule: null, dueOffsetDays: null, depositPercent: null, ...over });
const purchase = (over = {}) => ({ id: 'p1', supplierName: 'Nile', status: 'ORDERED', currencyCode: 'EGP', paymentsDeclined: false, lines: [{ units: 1, unitCost: 300 }], payments: [payment()], ...over });

function setup(over: { rows?: CashOrderRow[]; settings?: object; balance?: object | null; connectedAt?: Date | null; purchases?: unknown[]; paid?: unknown[]; plan?: object; costs?: number | null; unknownCosts?: string[]; ads?: Map<string, number | null>; adsSyncedAt?: Date | null; blocked?: boolean; charges?: Parameters<typeof spreadCharges>[0]; refunds?: unknown[]; truncated?: boolean } = {}) {
  const rows = over.rows ?? daily();
  const repository = {
    firstOrderAt: vi.fn().mockResolvedValue(new Date('2025-01-01T10:00:00Z')),
    orders: vi.fn().mockResolvedValue({ rows, truncated: over.truncated ?? false }),
    paidThroughGateway: vi.fn().mockResolvedValue(new Set()),
    refunds: vi.fn().mockResolvedValue({ rows: over.refunds ?? [], truncated: false }),
  };
  const store = { storeSettings: vi.fn().mockResolvedValue({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }), courierConnection: vi.fn().mockResolvedValue(over.connectedAt ? { createdAt: over.connectedAt } : null) };
  const settings = {
    settings: vi.fn().mockResolvedValue({ codPayoutDelayDays: 7, cardPayoutDelayDays: 2, lowCashLevel: 500, ...over.settings }),
    current: vi.fn().mockResolvedValue(over.balance === undefined ? { amount: 1000, asOfDate: TODAY, currency: 'EGP' } : over.balance),
  };
  const money = {
    cashInputs: vi.fn().mockResolvedValue({ truncated: false, otherCurrency: 0, orders: new Map(rows.map((r) => [r.orderId, { date: r.createdAt.toISOString().slice(0, 10), costs: over.costs === undefined ? 10 : over.costs, unknownCosts: over.unknownCosts, returnShipping: undefined }])), adSpend: over.ads ?? new Map(), adSpendBlocked: over.blocked ?? false, adsSyncedAt: over.adsSyncedAt }),
  };
  const operating = { cashCosts: vi.fn().mockImplementation(async (_s: string, r: { from: string; to: string }) => ({ spread: spreadCharges(over.charges ?? [], r.from, r.to, 'EGP'), payments: null })) };
  const purchases = { outstanding: vi.fn().mockResolvedValue(over.purchases ?? []), hasAny: vi.fn().mockResolvedValue(over.purchases !== undefined), paidSince: vi.fn().mockResolvedValue(over.paid ?? []) };
  const plan = { read: vi.fn().mockResolvedValue({ suppliers: [], truncated: null, ...over.plan }) };
  const convert = vi.fn().mockImplementation(async (amount: number, from: string, to: string) => (from === to ? amount : null));
  const service = new CashForecastService(repository, store as never, settings, money as never, operating as never, purchases as never, plan as never, convert, () => new Date(`${TODAY}T09:00:00Z`));
  const read = (query = {}) => service.read('s1', { weeks: 4, includeSuggested: false, adSpendChangePercent: 0, ...query });
  return { read, repository, store, money, operating, purchases, plan };
}
type Answer = Awaited<ReturnType<ReturnType<typeof setup>['read']>>;
const keys = (items: Array<{ key: string }>) => items.map((i) => i.key);
const text = (answer: Answer, key: string) => [...answer.missing, ...answer.assumptions].find((i) => i.key === key)?.text;

describe('cash forecast service', () => {
  it('answers the contract’s shape, for a store without a courier', async () => {
    const t = setup({ purchases: [purchase()] });
    const answer = await t.read();
    expect(Object.keys(answer).sort()).toEqual(['assumptions', 'balance', 'courier', 'currency', 'lowest', 'missing', 'settings', 'today', 'warning', 'weeks']);
    expect(answer).toMatchObject({ currency: 'EGP', today: TODAY, balance: { amount: 1000, asOfDate: TODAY, ageDays: 0 }, courier: { connected: false, note: 'Sales are assumed at order creation.' } });
    // Card, 2 days: owed 8, 9 March and pace from the 11th paid 13, 14: 4 x 100 - 4 x 10. Next week 700 - 70 - 300.
    expect(answer.weeks.map((w) => w.closing)).toEqual([1360, 1690, 2320, 2950]);
    expect(answer.weeks[1]!.stockPayments).toEqual([{ purchaseId: 'p1', supplierName: 'Nile', label: 'BALANCE', dueDate: '2026-03-18', amount: 300, suggested: false }]);
    expect(answer.warning).toEqual({ state: 'OK', week: null, shortBy: null, message: 'Cash stays at or above your level of EGP 500.00 for 4 weeks. The lowest is EGP 1,360.00, in the week of 10 Mar.' });
    expect(keys(answer.missing)).toEqual(['fixed_costs']);
    expect(text(answer, 'payout_delays')).toBe('Payout dates are based on your own setting: card payments 2 days after the order. No connected source gives the real payout dates.');
    expect(t.plan.read).not.toHaveBeenCalled();
  });

  it('reads every source for this store only, once, over bounded windows', async () => {
    const t = setup({ connectedAt: new Date('2025-06-01T00:00:00Z') });
    await t.read({ weeks: 13 });
    for (const call of [t.repository.firstOrderAt, t.repository.orders, t.repository.paidThroughGateway, t.repository.refunds, t.store.courierConnection, t.money.cashInputs, t.operating.cashCosts, t.purchases.outstanding, t.purchases.hasAny, t.purchases.paidSince]) {
      expect(call).toHaveBeenCalledTimes(1);
      expect(call.mock.calls[0]![0]).toBe('s1');
    }
    // 60 days back for parcels on the way, 74 for the delivery rate, 28 for the pace.
    expect(t.money.cashInputs.mock.calls[0]![1]).toEqual({ ordersFrom: '2026-01-09', adsFrom: '2026-02-10', to: TODAY });
    expect(t.repository.orders.mock.calls[0]![2].toISOString()).toBe('2025-12-25T22:00:00.000Z');
    expect(t.operating.cashCosts.mock.calls[0]![1]).toMatchObject({ from: TODAY, to: '2026-06-06' });
  });

  it('without a balance shows the money in and out, and asks for the balance', async () => {
    const answer = await setup({ balance: null }).read();
    expect(answer).toMatchObject({ balance: null, lowest: null, warning: { state: 'UNKNOWN', week: null, shortBy: null, message: 'Enter how much cash you have to see whether it runs low.' } });
    expect(answer.weeks[0]).toMatchObject({ opening: null, closing: null, net: 360 });
    expect(keys(answer.missing)).toEqual(['balance', 'fixed_costs', 'purchases']);
    expect(await setup({ balance: { amount: null, asOfDate: '2026-03-01', currency: 'USD' } }).read()).toMatchObject({ balance: null, missing: expect.arrayContaining([expect.objectContaining({ key: 'balance_currency' })]) });
  });

  it('asks for what the merchant has not set, and guesses none of it', async () => {
    const rows = [...daily(), ...daily({ gatewayKeys: ['cash_on_delivery'], financialStatus: 'PENDING' }).map((r) => ({ ...r, orderId: `c-${r.orderId}` }))];
    const answer = await setup({ rows, settings: { codPayoutDelayDays: null, cardPayoutDelayDays: null, lowCashLevel: null } }).read();
    expect(keys(answer.missing)).toEqual(['cod_payout_delay', 'card_payout_delay', 'fixed_costs', 'purchases', 'low_cash_level']);
    expect(answer.weeks.every((w) => w.in.cod === null && w.in.card === null && w.out.shippingAndFees === null && w.net === null)).toBe(true);
    expect(answer.settings).toEqual({ codPayoutDelayDays: null, cardPayoutDelayDays: null, lowCashLevel: null });
    expect(text(answer, 'payout_delays')).toBeUndefined();
  });

  it('moves an older balance by the supplier payments made since, and says from what', async () => {
    const t = setup({ balance: { amount: 5000, asOfDate: '2026-03-05', currency: 'EGP' }, purchases: [], paid: [{ amount: 1200, currencyCode: 'EGP', paidDate: '2026-03-08' }] });
    const answer = await t.read();
    // Read from the day itself, so that a payment on that day can be mentioned. It is not taken off.
    expect(t.purchases.paidSince).toHaveBeenCalledWith('s1', '2026-03-04', TODAY);
    expect(answer.balance).toEqual({ amount: 5000, asOfDate: '2026-03-05', ageDays: 5 });
    expect(answer.weeks[0]!.opening).toBe(3800);
    expect(text(answer, 'balance_date')).toBe('The forecast starts from the EGP 5,000.00 you entered for 5 Mar, less EGP 1,200.00 paid to suppliers since. Other money that moved since then is not known, so it is not counted.');
  });

  it('is never OK while something to pay in these weeks may be missing, and says what', async () => {
    const plan = (item: object, terms: object | null) => ({ suppliers: [{ supplierName: 'Nile', terms, items: [{ suggestedUnits: 5, unitCost: 140, orderBy: '2026-03-12', arrivesBy: '2026-03-26', ...item }] }] });
    const terms = { supplierName: 'Nile', depositPercent: 0, balanceDue: 'ON_ARRIVAL', balanceDays: null };
    const known = 'On what is known, cash stays at or above your level of EGP 500.00 for 4 weeks, but this does not include';
    // 1,000 + 360 = 1,360 is the lowest in each of them, worked out without the missing payment.
    const lowest = { week: '2026-03-10', closing: 1360 };
    for (const [over, query, what] of [
      [{ purchases: [purchase({ payments: [] })] }, {}, '1 purchase without known payments'],
      [{ purchases: [purchase({ payments: [payment({ dueDate: null })] })] }, {}, '1 supplier payment without a date'],
      [{ purchases: [], plan: plan({}, null) }, { includeSuggested: true }, 'suggested orders without payment terms or a cost'],
      [{ purchases: [], plan: plan({ unitCost: null }, terms) }, { includeSuggested: true }, 'suggested orders without payment terms or a cost'],
      [{ purchases: [], plan: plan({ arrivesBy: null }, terms) }, { includeSuggested: true }, '1 supplier payment without a date'],
    ] as Array<[Parameters<typeof setup>[0], object, string]>) {
      const answer = await setup(over).read(query);
      expect(answer.lowest).toEqual(lowest);
      expect(answer.warning).toEqual({ state: 'UNKNOWN', week: null, shortBy: null, message: `${known} ${what}. The lowest known balance is EGP 1,360.00, in the week of 10 Mar.` });
    }
    // Suggested orders nobody asked for, a payment after the last week, and "nothing to pay" change nothing.
    expect((await setup({ purchases: [], plan: plan({}, null) }).read()).warning.state).toBe('OK');
    expect((await setup({ purchases: [purchase({ payments: [], paymentsDeclined: true })] }).read()).warning.state).toBe('OK');
    const after = await setup({ purchases: [purchase({ payments: [payment({ dueDate: '2026-05-01', amount: 900 })] })] }).read();
    expect(after.warning).toMatchObject({ state: 'OK', message: 'Cash stays at or above your level of EGP 500.00 for 4 weeks. The lowest is EGP 1,360.00, in the week of 10 Mar. This does not include 1 supplier payment due after 4 Apr.' });
    // A shortage that is known stays one: 1,000 + 360 - 1,600 = -240.
    const short = await setup({ purchases: [purchase({ payments: [payment({ dueDate: '2026-03-12', amount: 1600 })] }), purchase({ payments: [] })] }).read();
    expect(short.warning).toMatchObject({ state: 'BELOW_ZERO', week: '2026-03-10', shortBy: 240 });
    expect(short.warning.message).toMatch(/This does not include 1 purchase without known payments\.$/);
  });

  it('a payment on the day of the balance is taken to be in it, and that is said', async () => {
    const answer = await setup({ balance: { amount: 5000, asOfDate: '2026-03-08', currency: 'EGP' }, purchases: [], paid: [{ amount: 800, currencyCode: 'EGP', paidDate: '2026-03-08' }, { amount: 200, currencyCode: 'EGP', paidDate: '2026-03-09' }] }).read();
    expect(answer.weeks[0]!.opening).toBe(4800);
    expect(text(answer, 'paid_on_balance_day')).toBe('1 supplier payment was marked paid on 8 Mar, the day of your balance. It is taken to be in that balance already. If not, enter your balance again.');
    expect(keys((await setup().read()).assumptions)).not.toContain('paid_on_balance_day');
  });

  it('asks the buying plan for every order due inside the weeks, and is not OK when the plan is cut short', async () => {
    const t = setup({ purchases: [], plan: { truncated: { shown: 500, total: 2000 } } });
    const answer = await t.read({ includeSuggested: true });
    // 10 March to 4 April is 25 days.
    expect(t.plan.read).toHaveBeenCalledWith('s1', { listDays: 25 });
    expect(answer.warning.state).toBe('UNKNOWN');
    expect(answer.warning.message).toMatch(/but this does not include suggested orders for 1,500 other variants\./);
  });

  it('ad spend is unknown when the ad accounts were not synced for days, and names no pace it does not use', async () => {
    const at = (date: string) => new Date(`${date}T03:00:00Z`);
    const ads = new Map(daily().map((r) => [r.createdAt.toISOString().slice(0, 10), 20 as number | null]));
    expect((await setup({ ads, adsSyncedAt: at(TODAY) }).read()).weeks[1]!.out.adSpend).toBe(140);
    const old = await setup({ ads, adsSyncedAt: at('2026-03-06') }).read();
    expect(old.weeks[1]!.out.adSpend).toBeNull();
    expect(text(old, 'ad_spend')).toMatch(/not synced in the last days/);
    expect((await setup({ ads, adsSyncedAt: null }).read()).warning.state).toBe('UNKNOWN');
    const young = setup({ rows: [] });
    young.repository.firstOrderAt.mockResolvedValue(null);
    expect(keys((await young.read()).assumptions)).not.toContain('pace');
  });

  it('says how to fill in payment methods that were not saved', async () => {
    const answer = await setup({ rows: daily({ gatewayKeys: [] }) }).read();
    const item = answer.missing.find((m) => m.key === 'payment_method');
    expect(item?.fixPath).toBe('/app/integrations#shopify-integration');
    expect(item?.text).toMatch(/open Connections and press Sync all Shopify data on the Shopify card\.$/);
  });

  it('the warning names every payment it leaves out', async () => {
    const purchases = [purchase({ payments: [payment({ dueDate: null }), payment({ dueDate: '2026-05-01', amount: 900 })] }), purchase({ payments: [] })];
    const answer = await setup({ purchases }).read();
    expect(answer.warning.state).toBe('UNKNOWN');
    expect(answer.warning.message).toMatch(/but this does not include 1 supplier payment without a date, 1 purchase without known payments and 1 supplier payment due after 4 Apr\. /);
    expect(keys(answer.missing)).toEqual(['fixed_costs', 'payment_date', 'purchase_total', 'payments_after_horizon']);
    expect(text(answer, 'payments_after_horizon')).toBe('1 supplier payment, EGP 900.00, is due after 4 Apr, the last day shown.');
  });

  it('says when, how low and how much is short', async () => {
    const answer = await setup({ purchases: [purchase({ payments: [payment({ dueDate: '2026-03-12', amount: 1600 }), payment({ dueDate: '2026-03-17', amount: 1000 })] })] }).read();
    // Week 1: 1,000 + 360 - 1,600 = -240. Week 2: -240 + 630 - 1,000 = -610. Week 3: +20.
    expect(answer.weeks.map((w) => w.closing)).toEqual([-240, -610, 20, 650]);
    expect(answer.lowest).toEqual({ week: '2026-03-15', closing: -610 });
    expect(answer.warning).toEqual({ state: 'BELOW_ZERO', week: '2026-03-10', shortBy: 610, message: 'Cash goes below zero in the week of 10 Mar. At the lowest, in the week of 15 Mar, you are EGP 610.00 short.' });
  });

  it('a known short week is said, with a later week unknown, and the message says the later weeks are not known', async () => {
    // Week 1: 1,000 + 360 - 1,600 = -240. The dollar payment of 18 March has no rate, so every week from 15 March on is unknown.
    const purchases = [purchase({ payments: [payment({ dueDate: '2026-03-12', amount: 1600 })] }), purchase({ currencyCode: 'USD' })];
    const answer = await setup({ purchases }).read();
    expect(answer.weeks.map((w) => w.closing)).toEqual([-240, null, null, null]);
    expect(answer.lowest).toEqual({ week: '2026-03-10', closing: -240 });
    expect(answer.warning).toEqual({ state: 'BELOW_ZERO', week: '2026-03-10', shortBy: 240, message: 'Cash goes below zero in the week of 10 Mar. You are EGP 240.00 short that week. Weeks from 15 Mar on are not known, so more can be missing. See what is missing.' });
    expect(keys(answer.missing)).toContain('payment_currency');
    // The first two weeks are known: -240, then -240 + 630 - 1,000 = -610. The dollar payment moves to 24 March.
    const two = await setup({ purchases: [purchase({ payments: [payment({ dueDate: '2026-03-12', amount: 1600 }), payment({ dueDate: '2026-03-17', amount: 1000 })] }), purchase({ currencyCode: 'USD', payments: [payment({ dueDate: '2026-03-24' })] })] }).read();
    expect(two.warning).toMatchObject({ state: 'BELOW_ZERO', week: '2026-03-10', shortBy: 610 });
    expect(two.warning.message).toBe('Cash goes below zero in the week of 10 Mar. At the lowest known, in the week of 15 Mar, you are EGP 610.00 short. Weeks from 22 Mar on are not known, so more can be missing. See what is missing.');
  });

  it('an unknown week with no known short week before it leaves the warning unknown', async () => {
    // 1,360 in week 1, above the level of 500. Week 2 is unknown, so nobody can say what the 9,000 of week 3 does.
    const answer = await setup({ purchases: [purchase({ currencyCode: 'USD' }), purchase({ payments: [payment({ dueDate: '2026-03-24', amount: 9000 })] })] }).read();
    expect(answer.weeks.map((w) => w.closing)).toEqual([1360, null, null, null]);
    expect(answer).toMatchObject({ lowest: null, warning: { state: 'UNKNOWN', week: null, shortBy: null, message: 'Some amounts are not known, so the balance cannot be worked out for every week. See what is missing.' } });
  });

  it('asks how a received purchase is paid when that is not known', async () => {
    const answer = await setup({ purchases: [purchase({ status: 'RECEIVED', payments: [] })] }).read();
    expect(text(answer, 'purchase_total')).toBe('1 purchase has no known payments, because a cost or the supplier’s terms were not known. Enter what you will pay and when, or that there is nothing to pay.');
    expect(answer.warning.message).toMatch(/this does not include 1 purchase without known payments\./);
    expect(answer.weeks.map((w) => w.out.stock)).toEqual([0, 0, 0, 0]);
  });

  it('says what to do when the courier gives no fee, and guesses none', async () => {
    const courier = await setup({ costs: null, unknownCosts: ['COURIER_SHIPPING'] }).read();
    expect(courier.weeks.every((w) => w.out.shippingAndFees === null)).toBe(true);
    expect(courier.missing.find((m) => m.key === 'courier_shipping_fee')).toEqual({ key: 'courier_shipping_fee', text: 'There is no usable shipping fee from the courier in EGP for 28 orders: the courier gave none, or no parcel is linked yet. You can use your own shipping cost instead of the courier’s, with a start date before these orders. It then counts in your profit numbers too.', fixPath: '/app/settings?tab=shipping' });
    const own = (await setup({ costs: null, unknownCosts: ['SHIPPING'] }).read()).missing;
    expect(own.find((m) => m.key === 'shipping_cost')).toEqual({ key: 'shipping_cost', text: 'The shipping cost of 28 orders is not known. Set your shipping cost, with a start date before these orders.', fixPath: '/app/settings?tab=shipping' });
    expect(keys(own)).not.toContain('shipping_and_fees');
    expect(keys(courier.missing)).not.toContain('shipping_and_fees');
    // Another cost is unknown as well: both are asked for, not one after the other.
    expect(keys((await setup({ costs: null, unknownCosts: ['COURIER_SHIPPING', 'OTHER'] }).read()).missing)).toEqual(expect.arrayContaining(['courier_shipping_fee', 'shipping_and_fees']));
    const returned = await setup({ rows: [...daily(), row('2026-03-08', { orderId: 'back', shipments: [{ shipmentId: 's', provider: 'BOSTA', kind: 'RETURN_TO_SENDER', status: 'RETURNED', statusOccurredAt: null, successorShipmentId: null, superseded: false, everDelivered: false, deliveredAt: null, codAmount: null, currencyCode: null, shippingFee: null, codFee: null }] })] }).read();
    expect(text(returned, 'courier_return_fee')).toBe('There is no usable return shipping fee from the courier in EGP for 1 order that has a return parcel. It is not guessed, so shipping and fees are not known until the courier gives it.');
    expect(keys(returned.missing)).not.toContain('shipping_and_fees');
  });

  it('adds the suggested orders only when asked, and never a part of their cost', async () => {
    // 5 x 140 = 700.
    const item = { suggestedUnits: 5, unitCost: 140 as number | null, orderBy: '2026-03-12', arrivesBy: '2026-03-26' };
    const terms = { supplierName: 'Nile', depositPercent: 100, balanceDue: 'ON_ORDER', balanceDays: null };
    const plan = { suppliers: [{ supplierName: 'Nile', terms, items: [item] }, { supplierName: 'Delta', terms, items: [item, { ...item, unitCost: null }] }, { supplierName: null, terms: null, items: [item] }] };
    const answer = await setup({ plan, purchases: [] }).read({ includeSuggested: true });
    expect(answer.weeks.flatMap((w) => w.stockPayments)).toEqual([{ purchaseId: null, supplierName: 'Nile', label: 'DEPOSIT', dueDate: '2026-03-12', amount: 700, suggested: true }]);
    expect(keys(answer.missing)).toEqual(['fixed_costs', 'supplier_terms', 'suggested_cost']);
    expect(answer.warning.message).toMatch(/does not include suggested orders without payment terms or a cost\. /);
    expect(keys(answer.assumptions)).toContain('suggested_orders');
  });

  it('changes ad spend only, and says that sales are kept', async () => {
    const ads = new Map(Array.from({ length: 28 }, (_, i) => [addDateDays(TODAY, i - 28), 20]));
    const [full, half] = [await setup({ ads }).read(), await setup({ ads }).read({ adSpendChangePercent: -50 })];
    expect(full.weeks.map((w) => w.out.adSpend)).toEqual([80, 140, 140, 140]);
    expect(half.weeks.map((w) => w.out.adSpend)).toEqual([40, 70, 70, 70]);
    expect(half.weeks.map((w) => w.in)).toEqual(full.weeks.map((w) => w.in));
    expect(keys(full.assumptions)).not.toContain('ad_spend_change');
    expect(text(half, 'ad_spend_change')).toMatch(/^Ad spend is cut by 50%\. Sales are kept as they are/);
    const blocked = await setup({ blocked: true }).read();
    expect(blocked.weeks[0]!.out.adSpend).toBeNull();
    expect(keys(blocked.missing)).toContain('ad_spend');
  });

  it('names what is not known about costs, refunds and payment methods', async () => {
    expect(keys((await setup({ costs: null }).read()).missing)).toContain('shipping_and_fees');
    expect(keys((await setup({ truncated: true }).read()).missing)).toContain('too_many_orders');
    expect(keys((await setup({ refunds: [{ amount: null, at: new Date('2026-03-08T10:00:00Z') }] }).read()).missing)).toContain('refunds');
    const mixed = await setup({ rows: [...daily(), row('2026-03-08', { orderId: 'mixed', gatewayKeys: ['paymob', 'cash_on_delivery'] })] }).read();
    expect(text(mixed, 'payment_method')).toMatch(/^Shopify does not say how 1 recent order was paid/);
    // The same order from before the pace, too old to be paid out still, is not in the way.
    expect(keys((await setup({ rows: [...daily(), row('2026-01-20', { orderId: 'mixed', gatewayKeys: [] })] }).read()).missing)).not.toContain('payment_method');
  });

  it('a fixed cost without a rate makes every week of its month unknown, a one-off only its own', async () => {
    const charge = (kind: 'FIXED' | 'ONE_OFF', when: string, amount: number | null) => ({ kind, id: `${kind}${when}`, name: 'x', category: 'OTHER', when, amount });
    const answer = await setup({ charges: [charge('FIXED', '2026-04', null), charge('ONE_OFF', '2026-03-17', null)] }).read();
    expect(answer.weeks.map((w) => w.out.fixedCosts)).toEqual([0, 0, 0, null]);
    expect(answer.weeks.map((w) => w.out.oneOffs)).toEqual([0, null, 0, 0]);
    expect(text(answer, 'cost_currency')).toMatch(/^2 fixed or one-off costs are/);
  });

  it('with a courier uses the store’s own delivery rate, or says it is not known yet', async () => {
    const shipment = (status: CashShipment['status'], at: string): CashShipment => ({ shipmentId: 's', provider: 'BOSTA', kind: 'FORWARD', status, statusOccurredAt: new Date(at), successorShipmentId: null, superseded: false, everDelivered: status === 'DELIVERED', deliveredAt: null, codAmount: 100, currencyCode: 'EGP', shippingFee: 5, codFee: 1 });
    // One cash on delivery order a day for 74 days, delivered 2 days later, every fifth one refused.
    const rows = Array.from({ length: 74 }, (_, i) => addDateDays(TODAY, i - 74)).map((date, i) => row(date, { gatewayKeys: ['cash_on_delivery'], financialStatus: 'PENDING', shipments: date > '2026-03-07' ? [shipment('IN_TRANSIT', `${date}T12:00:00Z`)] : [shipment(i % 5 === 4 ? 'RETURNED' : 'DELIVERED', `${addDateDays(date, 2)}T10:00:00Z`)] }));
    const answer = await setup({ rows, connectedAt: new Date('2025-06-01T00:00:00Z') }).read();
    // Created 74 to 15 days ago: 60 orders, 12 refused: 80% collected.
    expect(answer.courier).toEqual({ connected: true });
    expect(text(answer, 'delivery_rate')).toMatch(/^80% of cash on delivery orders are expected to be delivered and paid, 2 days after the order on average\. This is your own rate over 60 finished orders/);
    // Later weeks are the pace alone: 7 x 100 x 80%.
    expect(answer.weeks[2]!.in.cod).toBe(560);
    const few = await setup({ rows: rows.slice(-40), connectedAt: new Date('2025-06-01T00:00:00Z') }).read();
    expect(few.weeks.every((w) => w.in.cod === null)).toBe(true);
    expect(text(few, 'delivery_rate')).toBe('Your delivery rate needs at least 30 finished cash on delivery orders. There are 26 so far.');
  });

  it('refuses an unknown store', async () => {
    const t = setup();
    t.store.storeSettings.mockResolvedValue(null);
    await expect(t.read()).rejects.toMatchObject({ statusCode: 404 });
  });
});
