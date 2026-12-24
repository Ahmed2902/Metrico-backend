import { describe, expect, it } from 'vitest';

import { canChangeStatus, followPurchase, mergePayments, paymentsFromTerms, PURCHASE_STATUSES, purchaseTotal, supplierKeyOf, type PurchaseDates, type StoredPayment } from '../../../src/modules/inventory/purchase.model.js';

const dates = (over: Partial<PurchaseDates> = {}): PurchaseDates => ({ orderDate: '2026-03-01', expectedArrivalDate: null, receivedDate: null, ...over });
const terms = { depositPercent: 30, balanceDue: 'ON_ARRIVAL' as const, balanceDays: null };
const stored = (total = 1000, d = dates()): StoredPayment[] => paymentsFromTerms(terms, total, d).map((p, i) => ({ ...p, id: `p${i}` }));
const short = (payments: ReadonlyArray<{ label: string; dueDate: string | null; amount: number }>) => payments.map((p) => [p.label, p.dueDate, p.amount]);
const send = (p: StoredPayment, over = {}) => ({ id: p.id, label: p.label, dueDate: p.dueDate, amount: p.amount, ...over });

describe('purchase totals and names', () => {
  it('is unknown as soon as one cost is', () => {
    expect(purchaseTotal([{ units: 3, unitCost: 10.1 }, { units: 2, unitCost: 5 }])).toBe(40.3);
    expect(purchaseTotal([{ units: 3, unitCost: 10 }, { units: 2, unitCost: null }])).toBeNull();
    expect(purchaseTotal([{ units: 3, unitCost: 0 }])).toBe(0);
  });

  it('reads two spellings as one supplier', () => {
    expect(supplierKeyOf('  Nile   Textiles ')).toBe(supplierKeyOf('nile textiles'));
    expect(supplierKeyOf('   ')).toBeNull();
    expect(supplierKeyOf(null)).toBeNull();
  });
});

describe('payments built from terms', () => {
  it('deposit on the order date, balance on arrival, without a date until one is known', () => {
    expect(short(stored())).toEqual([['DEPOSIT', '2026-03-01', 300], ['BALANCE', null, 700]]);
    expect(short(stored(1000, dates({ expectedArrivalDate: '2026-03-20' })))[1]).toEqual(['BALANCE', '2026-03-20', 700]);
    expect(short(stored(1000, dates({ expectedArrivalDate: '2026-03-20', receivedDate: '2026-03-18' })))[1]).toEqual(['BALANCE', '2026-03-18', 700]);
  });

  it('balance on order, or some days after arrival', () => {
    expect(short(paymentsFromTerms({ ...terms, balanceDue: 'ON_ORDER' }, 1000, dates()))).toEqual([['DEPOSIT', '2026-03-01', 300], ['BALANCE', '2026-03-01', 700]]);
    expect(short(paymentsFromTerms({ depositPercent: 0, balanceDue: 'DAYS_AFTER_ARRIVAL', balanceDays: 30 }, 1000, dates({ expectedArrivalDate: '2026-03-20' })))).toEqual([['BALANCE', '2026-04-19', 1000]]);
  });

  it('makes one payment for 0% and 100%, and rounds without losing a cent', () => {
    expect(short(paymentsFromTerms({ ...terms, depositPercent: 100 }, 1000, dates()))).toEqual([['DEPOSIT', '2026-03-01', 1000]]);
    const odd = paymentsFromTerms({ ...terms, depositPercent: 33.33 }, 100.01, dates());
    expect(odd.map((p) => p.amount)).toEqual([33.33, 66.68]);
  });

  it('makes none without terms or a known total', () => {
    expect(paymentsFromTerms(null, 1000, dates())).toEqual([]);
    expect(paymentsFromTerms(terms, null, dates())).toEqual([]);
    expect(paymentsFromTerms(terms, 0, dates())).toEqual([]);
  });
});

describe('unpaid payments from terms follow the purchase', () => {
  it('move with the dates and the total', () => {
    expect(short(followPurchase(stored(), 2000, dates({ orderDate: '2026-03-05', expectedArrivalDate: '2026-04-01' })))).toEqual([['DEPOSIT', '2026-03-05', 600], ['BALANCE', '2026-04-01', 1400]]);
  });

  it('leave a paid payment alone: the balance takes what is left', () => {
    const [deposit, balance] = stored();
    const next = followPurchase([{ ...deposit!, paidDate: '2026-03-01' }, balance!], 2000, dates({ orderDate: '2026-03-09' }));
    expect(short(next)).toEqual([['DEPOSIT', '2026-03-01', 300], ['BALANCE', null, 1700]]);
  });

  it('take what was fixed by hand off the balance, never below zero', () => {
    const [deposit, balance] = stored();
    const typed: StoredPayment = { id: 'x', label: 'OTHER', dueDate: '2026-03-10', amount: 100, paidDate: null, fromTerms: false, dueRule: null, dueOffsetDays: null, depositPercent: null };
    expect(followPurchase([deposit!, balance!, typed], 1000, dates()).map((p) => p.amount)).toEqual([300, 600, 100]);
    expect(followPurchase([deposit!, balance!, { ...typed, amount: 5000 }], 1000, dates()).map((p) => p.amount)).toEqual([0, 0, 5000]);
  });

  it('keep their last known amounts while the total is unknown, and still move their dates', () => {
    expect(short(followPurchase(stored(), null, dates({ orderDate: '2026-03-07' })))).toEqual([['DEPOSIT', '2026-03-07', 300], ['BALANCE', null, 700]]);
  });

  it('settle: working them out twice changes nothing', () => {
    const once = followPurchase(stored(), 777.77, dates());
    expect(followPurchase(once, 777.77, dates())).toEqual(once);
  });
});

describe('the payment list on an edit', () => {
  const merged = (result: ReturnType<typeof mergePayments>) => {
    if ('problem' in result) throw new Error(result.problem);
    return result.payments;
  };

  it('an untouched payment stays from terms, a changed one is fixed by hand', () => {
    const [deposit, balance] = stored();
    const result = merged(mergePayments([deposit!, balance!], [send(deposit!), send(balance!, { amount: 650 })]));
    expect(result[0]).toEqual(deposit);
    expect(result[1]).toMatchObject({ id: 'p1', amount: 650, fromTerms: false, dueRule: null });
  });

  it('keeps the paid date of a paid payment sent back as it is, and refuses a changed or missing one', () => {
    const [deposit, balance] = stored();
    const paid = { ...deposit!, paidDate: '2026-03-01' };
    expect(merged(mergePayments([paid, balance!], [send(paid), send(balance!)]))[0]).toMatchObject({ paidDate: '2026-03-01', fromTerms: true });
    expect(mergePayments([paid, balance!], [send(paid, { amount: 1 }), send(balance!)])).toEqual({ problem: 'PAID_PAYMENT' });
    expect(mergePayments([paid, balance!], [send(balance!)])).toEqual({ problem: 'PAID_PAYMENT' });
    expect(mergePayments([paid], [])).toEqual({ problem: 'PAID_PAYMENT' });
  });

  it('refuses an id that is not on the purchase, or sent twice', () => {
    const [deposit] = stored();
    expect(mergePayments([deposit!], [send(deposit!), { id: 'other', label: 'OTHER', dueDate: null, amount: 1 }])).toEqual({ problem: 'UNKNOWN_PAYMENT' });
    expect(mergePayments([deposit!], [send(deposit!), send(deposit!)])).toEqual({ problem: 'UNKNOWN_PAYMENT' });
  });

  it('removes unpaid payments left out, and adds typed ones', () => {
    expect(merged(mergePayments(stored(), []))).toEqual([]);
    expect(merged(mergePayments(stored(), [{ label: 'OTHER', dueDate: null, amount: 5 }]))).toMatchObject([{ label: 'OTHER', fromTerms: false }]);
  });
});

describe('status changes', () => {
  it('allows only the agreed ones', () => {
    const allowed = PURCHASE_STATUSES.flatMap((from) => PURCHASE_STATUSES.filter((to) => canChangeStatus(from, to)).map((to) => `${from}>${to}`));
    expect(allowed).toEqual(['PLANNED>ORDERED', 'PLANNED>RECEIVED', 'PLANNED>CANCELLED', 'ORDERED>RECEIVED', 'ORDERED>CANCELLED']);
  });
});
