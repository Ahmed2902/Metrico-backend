import { describe, expect, it } from 'vitest';

import { canChangeStatus, followPurchase, lacksPaymentPlan, mergePayments, paymentsFromTerms, PURCHASE_STATUSES, purchaseTotal, supplierKeyOf, type PurchaseDates, type StoredPayment } from '../../../src/modules/inventory/purchase.model.js';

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
    expect(result[1]).toMatchObject({ id: 'p1', amount: 650, fromTerms: false });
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

describe('a total that rises after the balance is paid', () => {
  const arrival = dates({ expectedArrivalDate: '2026-03-20' });
  const allPaid = () => stored(1000, arrival).map((p) => ({ ...p, paidDate: '2026-03-02' }));
  const withIds = (list: ReturnType<typeof followPurchase>) => list.map((p, i) => ({ id: `n${i}`, ...p })) as StoredPayment[];

  it('adds one unpaid balance for the rest, on the due rule of the paid one, and leaves the paid ones alone', () => {
    const next = followPurchase(allPaid(), 1500, arrival);
    expect(next.slice(0, 2)).toEqual(allPaid());
    expect(next[2]).toEqual({ label: 'BALANCE', dueDate: '2026-03-20', amount: 500, paidDate: null, fromTerms: true, dueRule: 'ON_ARRIVAL', dueOffsetDays: null, depositPercent: null });
    expect(next).toHaveLength(3);
  });

  it('reuses it on later edits, shrinks it, and drops it at zero', () => {
    const added = withIds(followPurchase(allPaid(), 1500, arrival));
    expect(followPurchase(added, 1800, arrival).map((p) => p.amount)).toEqual([300, 700, 800]);
    expect(followPurchase(added, 1100, arrival).map((p) => p.amount)).toEqual([300, 700, 100]);
    expect(followPurchase(added, 1000, arrival)).toHaveLength(2);
    // The first balance is unpaid again: it takes everything that is left.
    expect(followPurchase([added[0]!, { ...added[1]!, paidDate: null }, added[2]!], 1500, arrival).map((p) => p.amount)).toEqual([300, 1200]);
  });

  it('is due on the order date when there was only a deposit', () => {
    const deposit = paymentsFromTerms({ ...terms, depositPercent: 100 }, 1000, arrival).map((p) => ({ ...p, id: 'd', paidDate: '2026-03-01' }));
    const added = withIds(followPurchase(deposit, 1200, arrival));
    expect(short(added)).toEqual([['DEPOSIT', '2026-03-01', 1000], ['BALANCE', '2026-03-01', 200]]);
    expect(followPurchase(added, 1000, arrival)).toHaveLength(1);
  });

  it('is never added when every payment was typed by hand, or the total is unknown', () => {
    expect(followPurchase(allPaid().map((p) => ({ ...p, fromTerms: false })), 1500, arrival)).toHaveLength(2);
    expect(followPurchase(allPaid(), null, arrival)).toHaveLength(2);
  });

  it('never brings back what the merchant removed or lowered by hand while the total stays the same', () => {
    const before = stored(1000, arrival);
    const lowered = mergePayments(before, [send(before[0]!), send(before[1]!, { amount: 600 })]);
    if ('problem' in lowered) throw new Error(lowered.problem);
    const kept = followPurchase(lowered.payments, 1000, arrival, { total: 1000, payments: before });
    expect(short(kept)).toEqual([['DEPOSIT', '2026-03-01', 300], ['BALANCE', '2026-03-20', 600]]);
    const removed = followPurchase([before[0]!], 1000, arrival, { total: 1000, payments: before });
    expect(short(removed)).toEqual([['DEPOSIT', '2026-03-01', 300]]);
    // Nor on the next change, whatever it is.
    expect(short(followPurchase(removed, 1000, dates({ orderDate: '2026-03-05' }), { total: 1000 }))).toEqual([['DEPOSIT', '2026-03-05', 300]]);
  });

  it('adds only the real rise when the merchant had left a part out, again and again', () => {
    // 1,000 with a 300 deposit: the merchant removed the balance, so 700 is left out on purpose.
    const before = stored(1000, arrival);
    // To 1,500: the deposit follows to 450 (30%), which takes 150 of the 500 rise. The other 350 is new money to pay.
    const first = withIds(followPurchase([before[0]!], 1500, arrival, { total: 1000, payments: before }));
    expect(short(first)).toEqual([['DEPOSIT', '2026-03-01', 450], ['BALANCE', '2026-03-20', 350]]);
    // Nothing changes: 1,500 - 450 - 350 = 700 stays left out.
    expect(short(followPurchase(first, 1500, arrival, { total: 1500 }))).toEqual(short(first));
    // To 2,000: deposit 600, so 350 more of the 500 rise.
    const second = followPurchase(first, 2000, arrival, { total: 1500 });
    expect(second.map((p) => p.amount)).toEqual([600, 350, 350]);
    expect(2000 - second.reduce((sum, p) => sum + p.amount, 0)).toBe(700);
  });
});

describe('a purchase without a payment plan', () => {
  it('is an open one with something to pay, no payments and no word that there are none', () => {
    const base = { status: 'ORDERED' as const, lines: [{ units: 1, unitCost: null }], payments: [], paymentsDeclined: false };
    expect(lacksPaymentPlan(base)).toBe(true);
    expect(lacksPaymentPlan({ ...base, lines: [{ units: 1, unitCost: 5 }] })).toBe(true);
    expect(lacksPaymentPlan({ ...base, paymentsDeclined: true })).toBe(false);
    expect(lacksPaymentPlan({ ...base, payments: [{}] })).toBe(false);
    expect(lacksPaymentPlan({ ...base, status: 'RECEIVED' })).toBe(false);
    expect(lacksPaymentPlan({ ...base, lines: [{ units: 1, unitCost: 0 }] })).toBe(false);
  });
});
