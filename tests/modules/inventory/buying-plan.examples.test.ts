import { describe, expect, it } from 'vitest';

import { addDateDays, storeDate } from '../../../src/lib/store-dates.js';
import { buildBuyingPlan, dueSoon, type PlanPurchase, type PlanVariant } from '../../../src/modules/inventory/buying-plan.model.js';
import { forecastFor } from '../../../src/modules/inventory/forecast.model.js';
import { purchasePaymentDrafts } from '../../../src/modules/inventory/purchase-findings.js';
import { balanceRuleOf, followPurchase, lastKnownTotal, leftOutAfterEdit, mergePayments, paymentsFromTerms, purchaseTotal, type PaymentPlan, type PaymentValue, type PurchaseDates, type StoredPayment } from '../../../src/modules/inventory/purchase.model.js';

const today = '2026-12-24';
interface V { v: number; available: number; incoming?: number; ordered?: number; planned?: number; lead?: number; buffer?: number; supplier?: string }
const variant = (id: string, x: V): PlanVariant => ({
  variantId: id, product: { id: `p-${id}`, title: id }, variant: { title: null, sku: null }, supplier: x.supplier ?? 'Nile',
  forecast: forecastFor({
    today, tracked: true,
    stock: { state: 'KNOWN', reason: null, counted: { onHand: x.available, available: x.available, committed: 0, incoming: x.incoming ?? 0 } } as never,
    velocity: { days: 28, unitsPerDay: x.v, unitsCounted: x.v * 28, daysCounted: 28, daysOutOfStock: 0, daysUnknown: 0, state: 'KNOWN', reason: null } as never,
    weeklyRates: [x.v, x.v, x.v, x.v],
    planning: { leadTimeDays: x.lead ?? 14, safetyBufferDays: x.buffer ?? 7, merchantConfirmed: true },
    onOrder: { ordered: x.ordered ?? 0, planned: x.planned ?? 0, expectedArrivalDate: null },
    addDays: addDateDays,
  }),
});
const plan = (variants: PlanVariant[], costs: Array<[string, number | null]> = [], coverDays = 30) =>
  buildBuyingPlan({ currency: 'EGP', today, coverDays, variants, unitCosts: new Map(costs), terms: new Map(), purchases: [], due: { amount: 0, reason: null }, truncated: null });
const item = (x: V, coverDays = 30) => plan([variant('a', x)], [], coverDays).suppliers[0]?.items[0];

describe('units, by hand', () => {
  it.each([
    ['fractional', { v: 0.35, available: 4 }, 14],
    ['no float extra', { v: 1.1, available: 0, buffer: 6 }, 55],
    ['oversold', { v: 2, available: -5 }, 107],
    ['incoming larger', { v: 2, available: 10, incoming: 30, ordered: 20 }, 62],
    ['ordered larger', { v: 2, available: 10, incoming: 20, ordered: 30 }, 62],
  ] as Array<[string, V, number]>)('%s', (_name, x, units) => expect(item(x)!.suggestedUnits).toBe(units));

  it('planned only', () => {
    const planned = item({ v: 2, available: 10, planned: 100 });
    expect(planned).toMatchObject({ suggestedUnits: 0, status: 'REORDER_NOW' });
    expect(planned!.reason).toMatch(/Place the order/);
  });

  it('floors the unrounded days for orderBy', () => {
    expect(item({ v: 50, available: 1399 })!.orderBy).toBe('2026-12-30'); // 6.98 days
  });
});

describe('units for a later order (new rule)', () => {
  it.each([
    ['base', { v: 2, available: 20 }, 30, 82],
    ['24 days ahead', { v: 2, available: 90 }, 30, 60],
    ['9 days ahead', { v: 2, available: 60 }, 30, 60],
    ['planned', { v: 2, available: 60, planned: 20 }, 30, 40],
    ['ordered', { v: 2, available: 20, ordered: 50 }, 30, 60],
    ['oversold', { v: 2, available: -5 }, 30, 107],
    ['fractional', { v: 0.35, available: 12 }, 30, 10],
    ['reorder soon', { v: 2, available: 54 }, 30, 60],
    ['cover 120', { v: 2, available: 90 }, 120, 240],
    ['last one listed', { v: 2, available: 101 }, 30, 59],
  ] as Array<[string, V, number, number]>)('%s', (_name, x, cover, units) => expect(item(x, cover)?.suggestedUnits).toBe(units));
  it('is not listed at exactly the period', () => expect(item({ v: 2, available: 102 })).toBeUndefined());
});

it('adds costs per supplier and says what is missing', () => {
  const r = plan([variant('a', { v: 2, available: 20 }), variant('b', { v: 2, available: 20 }), variant('c', { v: 2, available: 10, supplier: 'Delta' })], [['a', 10], ['b', null], ['c', 12.345]]);
  expect(r.suppliers.find((s) => s.supplierName === 'Nile')).toMatchObject({ suggestedCost: null, knownCost: 820, unitsWithoutCost: 82 });
  expect(r.suppliers.find((s) => s.supplierName === 'Delta')).toMatchObject({ suggestedCost: 1135.74, knownCost: 1135.74, unitsWithoutCost: 0 });
  expect(r.totals).toMatchObject({ suggestedCost: null, knownCost: 1955.74, unitsWithoutCost: 82 });
});

const dates = (over: Partial<PurchaseDates> = {}): PurchaseDates => ({ orderDate: '2026-12-01', expectedArrivalDate: '2027-01-10', receivedDate: null, ...over });
const terms = { depositPercent: 30, balanceDue: 'ON_ARRIVAL' as const, balanceDays: null };
const amounts = (list: readonly PaymentValue[]) => list.map((p) => p.amount);
const built = (total = 1000) => paymentsFromTerms(terms, total, dates());
const paid = (p: PaymentValue): PaymentValue => ({ ...p, paidDate: '2026-12-02' });
const rule = balanceRuleOf(terms);
/** Another total, one after the other. `leftOut` is what the merchant removed by hand before that. */
const totals = (start: readonly PaymentValue[], leftOut: number, ...rest: Array<number | null>) => rest.reduce<PaymentValue[]>((list, total) => followPurchase(list, total, dates(), { leftOut, balanceRule: rule }), [...start]);

describe('payments, by hand', () => {
  it('33.33% of 999.99', () => expect(amounts(paymentsFromTerms({ ...terms, depositPercent: 33.33 }, 999.99, dates()))).toEqual([333.3, 666.69]));

  it('a paid deposit, then another total', () => {
    const [deposit, balance] = built();
    for (const [total, left] of [[1200, 900], [800, 500], [200, 0]] as const)
      expect(amounts(followPurchase([paid(deposit!), balance!], total, dates(), { leftOut: 0, balanceRule: rule }))).toEqual([300, left]);
  });

  it('a removed balance: only the rise is added', () => {
    const [deposit] = built();
    expect(amounts(totals([deposit!], 700, 1500))).toEqual([450, 350]);
    expect(amounts(totals([paid(deposit!)], 700, 1500))).toEqual([300, 500]);
  });

  it('a removed balance stays out after up and down', () => expect(amounts(totals([built()[0]!], 700, 2000, 1000))).toEqual([300]));
  it('a removed balance stays out after down and up', () => expect(amounts(totals([built()[0]!], 700, 500, 1000))).toEqual([300]));
  it('a removed balance stays out after an unknown total', () => expect(amounts(totals([built()[0]!], 700, null, 1000))).toEqual([300]));

  it('unpaid again adds no payment', () => {
    const lowered = totals([paid(built(2000)[0]!)], 1400, 1000);
    expect(amounts(lowered)).toEqual([600]);
    expect(amounts(followPurchase(lowered.map((p) => ({ ...p, paidDate: null })), 1000, dates(), { leftOut: 1400, balanceRule: rule }))).toEqual([300]);
  });

  it.each([
    [{ expectedArrivalDate: '2027-01-31' }, '2027-03-02'],
    [{ expectedArrivalDate: '2027-02-10' }, '2027-03-12'],
    [{ expectedArrivalDate: '2027-02-10', receivedDate: '2027-02-12' }, '2027-03-14'],
    [{ expectedArrivalDate: '2028-01-31' }, '2028-03-01'],
  ])('30 days after arrival %j', (over, due) => {
    const start = paymentsFromTerms({ depositPercent: 30, balanceDue: 'DAYS_AFTER_ARRIVAL', balanceDays: 30 }, 1000, dates());
    expect(followPurchase(start, 1000, dates(over))[1]!.dueDate).toBe(due);
  });
});

describe('due in 30 days, by hand', () => {
  const buy = (currencyCode: string, ...payments: Array<[string | null, number]>): PlanPurchase => ({ status: 'ORDERED', currencyCode, paymentsDeclined: false, lines: [{ units: 1, unitCost: 1 }], payments: payments.map(([dueDate, amount]) => ({ dueDate, amount, paidDate: null })) });
  const due = (...p: PlanPurchase[]) => dueSoon(p, today, 'EGP', async (amount, from) => (from === 'USD' ? amount * 48.35 : null));
  const egp = buy('EGP', ['2026-12-01', 100], ['2027-01-23', 200], ['2027-01-24', 400]);
  it('late and day 30 count, day 31 does not', async () => expect(await due(egp)).toEqual({ amount: 300, reason: null }));
  it('another currency', async () => expect((await due(egp, buy('USD', ['2027-01-02', 10]))).amount).toBe(783.5));
  it('undated', async () => {
    const r = await due(egp, buy('EGP', [null, 5]));
    expect(r.amount).toBeNull();
    expect(r.reason).toMatch(/no due date/);
  });
});

it.each([
  ['2026-12-24T21:59:59Z', '2026-12-24'], ['2026-12-24T22:00:00Z', '2026-12-25'],
  ['2026-07-10T20:59:59Z', '2026-07-10'], ['2026-07-10T21:00:00Z', '2026-07-11'],
])('Cairo day at %s', (instant, day) => expect(storeDate(new Date(instant), 'Africa/Cairo')).toBe(day));

it('splits late and upcoming money in the finding', () => {
  const pays = [['2026-12-01', 100], ['2026-12-20', 250.5], ['2026-12-24', 40], ['2026-12-31', 60], ['2027-01-01', 999]] as Array<[string, number]>;
  const [d] = purchasePaymentDrafts([{ id: 'p', supplierName: 'Nile', status: 'ORDERED', orderDate: '2026-12-01', currencyCode: 'EGP', payments: pays.map(([dueDate, amount]) => ({ dueDate, amount, paidDate: null })) }], today);
  expect(d!.evidence).toMatchObject({ amountDue: 450.5, amountLate: 350.5, lateSince: '2026-12-01', amountUpcoming: 100, nextDueDate: '2026-12-24', paymentsDue: 4 });
  expect(d!.suggestedAction).toBe('Pay Nile EGP 350.50 now (the oldest was due 1 Dec) and set aside EGP 100.00, the first due today. Mark each payment as paid on the purchase once it is done.');
});

describe('what the merchant leaves out', () => {
  type State = { payments: StoredPayment[]; plan: PaymentPlan; total: number | null; dates: PurchaseDates };
  let id = 0;
  const stored = (list: readonly PaymentValue[]) => list.map((p) => ({ id: `n${(id += 1)}`, ...p })) as StoredPayment[];
  const start = (total = 1000, t = terms): State => ({ payments: stored(paymentsFromTerms(t, total, dates())), plan: { leftOut: 0, balanceRule: balanceRuleOf(t) }, total, dates: dates() });
  const follow = (s: State, over: Partial<State>): State => {
    const next = { ...s, ...over };
    return { ...next, payments: stored(followPurchase(next.payments, next.total, next.dates, next.plan)) };
  };
  /** The merchant sends a list, perhaps with another total in the same edit. */
  const edit = (s: State, change: (sent: Array<{ id?: string; label: 'DEPOSIT' | 'BALANCE' | 'OTHER'; dueDate: string | null; amount: number }>) => typeof sent, total = s.total): State => {
    const merged = mergePayments(s.payments, change(s.payments.map(({ id: key, label, dueDate, amount }) => ({ id: key, label, dueDate, amount }))));
    if ('problem' in merged) throw new Error(merged.problem);
    const leftOut = leftOutAfterEdit({ stored: s.payments, edited: merged.payments, plan: s.plan, totalBefore: s.total, total, dates: s.dates });
    const plan = { ...s.plan, leftOut };
    // As the service does it: without a known total, the last known one.
    return { ...s, plan, total, payments: stored(followPurchase(merged.payments, total ?? lastKnownTotal(s.payments, s.plan), s.dates, plan)) };
  };
  const show = (s: State) => s.payments.map((p) => [p.label, p.dueDate, p.amount]);
  const typed = (amount: number) => ({ label: 'OTHER' as const, dueDate: null, amount });

  it('a removed balance: 1,000 - 300 = 700 stays out, and a rise is due on arrival', () => {
    const s = edit(start(), (sent) => sent.slice(0, 1));
    expect(s.plan.leftOut).toBe(700);
    // 1,500: deposit 450, and 1,500 - 450 - 700 = 350 more. It follows the terms and the arrival date.
    const risen = follow(s, { total: 1500 });
    expect(show(risen)).toEqual([['DEPOSIT', '2026-12-01', 450], ['BALANCE', '2027-01-10', 350]]);
    expect(show(follow(risen, { dates: dates({ expectedArrivalDate: '2027-02-01' }) }))[1]).toEqual(['BALANCE', '2027-02-01', 350]);
  });

  it('a lowered balance: 1,000 - 300 - 500 = 200 stays out', () => {
    const s = edit(start(), ([deposit, balance]) => [deposit!, { ...balance!, amount: 500 }]);
    expect(s.plan.leftOut).toBe(200);
    expect(show(s).map((p) => p[2])).toEqual([300, 500]);
    // 1,500: deposit 450, balance fixed at 500, and 1,500 - 950 - 200 = 350.
    expect(show(follow(s, { total: 1500 })).map((p) => p[2])).toEqual([450, 500, 350]);
  });

  it('a list sent back untouched with a higher total leaves nothing out', () => {
    // All paid at 1,000, then 1,500: 500 more to pay.
    const s = start();
    const allPaid = { ...s, payments: s.payments.map((p) => ({ ...p, paidDate: '2026-12-02' })) };
    const risen = edit(allPaid, (sent) => sent, 1500);
    expect(risen.plan.leftOut).toBe(0);
    expect(show(risen).map((p) => p[2])).toEqual([300, 700, 500]);
  });

  it('a payment typed beside a balance that follows is taken off it, and given back when it is removed', () => {
    const added = edit(start(), (sent) => [...sent, typed(200)]);
    expect(show(added).map((p) => p[2])).toEqual([300, 500, 200]);
    expect(show(edit(added, (sent) => sent.slice(0, 2))).map((p) => p[2])).toEqual([300, 700]);
  });

  it('a payment typed for the left-out part covers it', () => {
    // 700 left out, then 2,000: deposit 600, balance 700. Typing 700 more covers everything: nothing is left out any more.
    const risen = follow(edit(start(), (sent) => sent.slice(0, 1)), { total: 2000 });
    const covered = edit(risen, (sent) => [...sent, typed(700)]);
    expect(covered.plan.leftOut).toBe(0);
    expect(show(covered).map((p) => p[2])).toEqual([600, 700, 700]);
  });

  it('a balance removed while the total is unknown stays out once it is known', () => {
    const s = edit(follow(start(), { total: null }), (sent) => sent.slice(0, 1));
    expect(s.plan.leftOut).toBe(700);
    expect(show(follow(s, { total: 1000 })).map((p) => p[2])).toEqual([300]);
  });

  const sums = (s: State) => show(s).map((p) => p[2]);
  const later = (sent: Array<{ id?: string; label: 'DEPOSIT' | 'BALANCE' | 'OTHER'; dueDate: string | null; amount: number }>, i: number) => sent.map((p, at) => (at === i ? { ...p, dueDate: '2027-02-01' } : p));
  const none = { ...terms, depositPercent: 0 };
  const full = { ...terms, depositPercent: 100 };

  // Every one starts at 1,000 and rises to 1,500: exactly 500 more to pay.
  it.each([
    ['0% deposit, only the date moved', none, (s: State) => edit(s, (x) => later(x, 0)), [1000, 500]],
    ['0% deposit, balance lowered to 600', none, (s: State) => edit(s, ([b]) => [{ ...b!, amount: 600 }]), [600, 500]],
    ['100% deposit lowered to 800', full, (s: State) => edit(s, ([d]) => [{ ...d!, amount: 800 }]), [800, 500]],
    ['30/70 lowered to 200 and 500', terms, (s: State) => edit(s, ([d, b]) => [{ ...d!, amount: 200 }, { ...b!, amount: 500 }]), [200, 500, 500]],
    ['30/70 replaced by two typed ones', terms, (s: State) => edit(s, () => [typed(400), typed(600)]), [400, 600, 500]],
    ['100% deposit replaced by a typed one', full, (s: State) => edit(s, () => [typed(1000)]), [1000, 500]],
  ])('a rise is never lost: %s', (_name, t, change, expected) => {
    const edited = change(start(1000, t));
    const risen = follow(edited, { total: 1500 });
    expect(sums(risen)).toEqual(expected);
    expect(show(follow(risen, { total: 1000 }))).toEqual(show(edited));
  });

  it('a rise in the same save as another change is not left out', () => {
    // Balance only moved to another day: 450 + 700, and 1,500 - 1,150 = 350 more.
    const moved = edit(start(), (sent) => later(sent, 1), 1500);
    expect([sums(moved), moved.plan.leftOut]).toEqual([[450, 700, 350], 0]);
    // Both paid, and 100 typed: 1,500 - 1,100 = 400 more.
    const s = start();
    const added = edit({ ...s, payments: s.payments.map((p) => ({ ...p, paidDate: '2026-12-02' })) }, (sent) => [...sent, typed(100)], 1500);
    expect([sums(added), added.plan.leftOut]).toEqual([[300, 700, 100, 400], 0]);
    // The balance of 700 removed: that stays out, the rise does not.
    const removed = edit(start(), (sent) => sent.slice(0, 1), 1500);
    expect([sums(removed), removed.plan.leftOut]).toEqual([[450, 350], 700]);
  });

  it('payments typed for a lower total leave nothing out', () => {
    const s = edit(start(), ([d, b]) => [{ ...d!, amount: 240 }, { ...b!, amount: 560 }], 800);
    expect([sums(s), s.plan.leftOut]).toEqual([[240, 560], 0]);
    expect(sums(follow(s, { total: 1000 }))).toEqual([240, 560, 200]);
  });

  it('a balance that is the only payment stays at 0, so a later rise is not lost', () => {
    // Balance lowered to 600 (400 left out), 1,500 adds 500, the 600 removed: 1,100. Down to 300: 0. Up to 1,500: 1,100 again.
    const risen = follow(edit(start(1000, none), ([b]) => [{ ...b!, amount: 600 }]), { total: 1500 });
    const alone = edit(risen, (sent) => sent.slice(1));
    expect(sums(alone)).toEqual([1100]);
    expect(sums(follow(alone, { total: 300 }))).toEqual([0]);
    expect(sums(follow(follow(alone, { total: 300 }), { total: 1500 }))).toEqual([1100]);
  });

  it('nothing to pay stays nothing to pay when the total rises', () => expect(sums(follow(edit(start(), () => []), { total: 1500 }))).toEqual([]));

  it('a payment typed while the total is unknown is taken off the balance', () => {
    const typing = edit(follow(start(), { total: null }), (sent) => [...sent, typed(200)]);
    expect(sums(typing)).toEqual([300, 500, 200]);
    const removed = edit(typing, ([d, , other]) => [d!, other!]);
    expect(removed.plan.leftOut).toBe(500);
    expect(sums(follow(removed, { total: 1500 }))).toEqual([450, 200, 350]);
  });

  describe('over random sequences', () => {
    const seeded = (seed: number) => (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    type Sent = Array<{ id?: string; label: 'DEPOSIT' | 'BALANCE' | 'OTHER'; dueDate: string | null; amount: number }>;
    const sum = (s: State) => s.payments.reduce((all, p) => all + p.amount, 0);
    const fixed = (s: State) => s.payments.filter((p) => !p.fromTerms || p.paidDate !== null).reduce((all, p) => all + p.amount, 0);
    /** Everything but the balance that takes what is left: fixed by hand, paid, or a deposit at its share. */
    const held = (s: State) => s.payments.filter((p) => !p.fromTerms || p.paidDate !== null || p.depositPercent !== null).reduce((all, p) => all + p.amount, 0);
    /** One change by hand. The amounts are chosen before, so the same change can be sent in one save or in two. */
    const handEdit = (random: (n: number) => number, s: State) => {
      const kind = (['amount', 'date', 'label', 'remove', 'add', 'replace', 'nothing'] as const)[random(7)]!;
      const at = random(s.payments.length);
      const amount = 1 + random(60_000) / 100;
      const open = s.payments[at]!.paidDate === null;
      const change = (sent: Sent): Sent => {
        if (kind === 'add') return [...sent, typed(amount)];
        if (kind === 'replace') return [...sent.filter((_, i) => s.payments[i]!.paidDate !== null), typed(amount), typed(amount / 2 > 1 ? Math.floor(amount / 2) : 1)];
        if (!open) return sent;
        if (kind === 'remove') return sent.length > 1 ? sent.filter((_, i) => i !== at) : sent;
        const over = { amount: { amount }, date: { dueDate: '2027-02-02' }, label: { label: 'OTHER' as const }, nothing: {} }[kind];
        return sent.map((p, i) => (i === at ? { ...p, ...over } : p));
      };
      return { kind, change };
    };
    const walk = (seed: number, check: (random: (n: number) => number, s: State, name: string) => void) => {
      const random = seeded(seed);
      for (let run = 0; run < 2500; run += 1) {
        const t = { depositPercent: [0, 30, 33.33, 100][random(4)]!, balanceDue: (['ON_ORDER', 'ON_ARRIVAL', 'DAYS_AFTER_ARRIVAL'] as const)[random(3)]!, balanceDays: 15 };
        let s = start(1000, t);
        for (let step = 0; step < 6; step += 1) {
          check(random, s, `run ${run} step ${step}`);
          const kind = random(6);
          const at = random(s.payments.length);
          if (kind === 0) s = follow(s, { total: 1 + random(300_000) / 100 });
          else if (kind === 1) s = follow(s, { total: null });
          else if (kind === 2) s = follow(s, { payments: s.payments.map((p, i) => (i === at ? { ...p, paidDate: p.paidDate === null ? '2026-12-05' : null } : p)) });
          else if (kind === 3) s = edit(s, handEdit(random, s).change, 1 + random(300_000) / 100);
          else s = edit(s, handEdit(random, s).change);
        }
      }
    };

    it('the payments and what is left out are the total, unless what is fixed or paid and left out is already more', () => {
      let checked = 0;
      walk(11, (_random, s, name) => {
        if (s.total === null) return;
        expect(s.plan.leftOut, name).toBeGreaterThanOrEqual(0);
        if (held(s) + s.plan.leftOut > s.total + 0.001) return void expect(sum(s) + s.plan.leftOut, name).toBeGreaterThan(s.total - 0.005);
        checked += 1;
        expect(sum(s) + s.plan.leftOut, name).toBeCloseTo(s.total, 2);
      });
      expect(checked).toBeGreaterThan(5000);
    });

    it('a rise adds exactly itself, or the part above what is already fixed or paid', () => {
      let above = 0;
      walk(12, (random, s, name) => {
        if (s.total === null) return;
        const rise = 1 + random(100_000) / 100;
        const added = sum(follow(s, { total: s.total + rise })) - sum(s);
        if (held(s) + s.plan.leftOut <= s.total + 0.001) return void expect(added, name).toBeCloseTo(rise, 2);
        // Without anything left out, and more fixed than the total was.
        if (s.plan.leftOut > 0) return;
        above += 1;
        expect(added, name).toBeCloseTo(Math.max(0, s.total + rise - fixed(s)), 2);
      });
      expect(above).toBeGreaterThan(100);
    });

    it('one save with a higher total is the payment edit first and the total second', () => {
      walk(13, (random, s, name) => {
        if (s.total === null) return;
        const { change } = handEdit(random, s);
        const total = s.total + random(100_000) / 100;
        const once = edit(s, change, total);
        const twice = follow(edit(s, change), { total });
        // The place in the list of a balance that only takes a rise can differ.
        const sorted = (x: State) => show(x).map((p) => p.join()).sort();
        expect([sorted(once), once.plan.leftOut], name).toEqual([sorted(twice), twice.plan.leftOut]);
      });
    });

    it('another date or label never changes what is left out', () => {
      walk(14, (random, s, name) => {
        const { kind, change } = handEdit(random, s);
        if (kind !== 'date' && kind !== 'label') return;
        const total = [s.total, null, 1 + random(300_000) / 100][random(3)]!;
        expect(edit(s, change, total).plan.leftOut, name).toBe(s.plan.leftOut);
      });
    });
  });

  it('gives the same payments for the same total and dates, whatever came between', () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const choices: Array<(s: State) => State> = [
      (s) => s,
      (s) => edit(s, (sent) => sent.slice(0, 1)),
      (s) => edit(s, (sent) => sent.map((p, i) => (i === sent.length - 1 ? { ...p, amount: Math.floor(p.amount / 3) } : p))),
      (s) => edit(s, (sent) => [...sent, typed(120)]),
      (s) => edit(s, () => [typed(1000)]),
      (s) => edit(s, () => [typed(400), typed(350)]),
      (s) => edit(s, (sent) => sent.map((p) => ({ ...p, dueDate: '2027-02-02' }))),
    ];
    for (let run = 0; run < 600; run += 1) {
      const t = { depositPercent: [0, 30, 33.33, 100][random(4)]!, balanceDue: (['ON_ORDER', 'ON_ARRIVAL', 'DAYS_AFTER_ARRIVAL'] as const)[random(3)]!, balanceDays: 15 };
      const first = choices[random(choices.length)]!(start(1000, t));
      let s = first;
      for (let step = 0; step < 8; step += 1) {
        const kind = random(4);
        if (kind === 0) s = follow(s, { total: 1 + random(400_000) / 100 });
        else if (kind === 1) s = follow(s, { total: null });
        else if (kind === 2) s = follow(s, { dates: dates({ expectedArrivalDate: [null, '2027-01-20', '2027-03-01'][random(3)]! }) });
        else {
          const at = random(s.payments.length);
          s = follow(s, { payments: s.payments.map((p, i) => (i === at ? { ...p, paidDate: '2026-12-05' } : p)) });
          // A paid payment keeps its amount through any total.
          const kept = s.payments[at]!.amount;
          s = follow(s, { total: 1 + random(400_000) / 100 });
          expect(s.payments[at]!.amount).toBe(kept);
          s = follow(s, { payments: s.payments.map((p) => ({ ...p, paidDate: null })) });
        }
        if (s.total !== null) expect(s.payments.filter((p) => p.fromTerms).reduce((sum, p) => sum + p.amount, 0)).toBeLessThanOrEqual(s.total + 0.001);
      }
      expect(show(follow(s, { total: first.total, dates: first.dates })), `run ${run}`).toEqual(show(first));
    }
  });
});

describe('stock on the arrival date', () => {
  it('lasts the buffer and the cover days, and less than a day more', () => {
    for (const v of [1, 2, 3, 4, 5, 7, 10, 25]) {
      for (let available = -5; available < 60 * v; available += 1) {
        const x = item({ v, available });
        if (!x || x.suggestedUnits === 0) continue;
        const days = Math.round((Date.parse(x.orderBy!) - Date.parse(today)) / 86_400_000);
        const daysLeft = (available + x.suggestedUnits - v * (days + 14)) / v;
        expect(daysLeft, `${v} a day, ${available} available`).toBeGreaterThanOrEqual(37);
        expect(daysLeft, `${v} a day, ${available} available`).toBeLessThan(38);
      }
    }
  });

  it('half a cent rounds up', () => {
    expect(purchaseTotal([{ units: 1, unitCost: 8.165 }])).toBe(8.17);
    expect(purchaseTotal([{ units: 3, unitCost: 1.005 }])).toBe(3.02); // 3.015
  });
});
