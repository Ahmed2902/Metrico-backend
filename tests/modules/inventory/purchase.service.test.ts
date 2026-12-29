import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';

import type { NewPurchase, PurchaseChange, PurchaseRow } from '../../../src/modules/inventory/purchase.repository.js';
import { purchaseCreateSchema, purchasePaymentsSchema, purchaseUpdateSchema, supplierTermsSchema } from '../../../src/modules/inventory/purchase.schema.js';
import { purchaseCostsSchema } from '../../../src/modules/inventory/purchase.schema.js';
import { countVariantsBySupplier, StockPurchaseService, type PurchaseView } from '../../../src/modules/inventory/purchase.service.js';

const STORE = randomUUID();
const TODAY = '2026-03-10';
const VARIANT = randomUUID();

/** The repository's contract in memory: rows are kept per store, and `change` applies what `decide` returns. */
class FakeRepository {
  full = false;
  lastArrival: PurchaseChange['arrival'];
  rows = new Map<string, PurchaseRow & { storeId: string; clientRequestId: string | null }>();
  savedTerms = new Map<string, never>();
  async storeInfo() {
    return { currencyCode: 'EGP', ianaTimezone: 'UTC' };
  }
  async terms() {
    return this.savedTerms;
  }
  async termsFor(_storeId: string, key: string) {
    return this.savedTerms.get(key) ?? null;
  }
  async saveTerms(_storeId: string, _userId: string | null, key: string, value: never) {
    this.savedTerms.set(key, value);
    return value;
  }
  async ownedVariantIds(_storeId: string, ids: string[]) {
    return new Set(ids.filter((id) => id === VARIANT));
  }
  async find(storeId: string, id: string) {
    const row = this.rows.get(id);
    return row?.storeId === storeId ? row : null;
  }
  async findByRequest(storeId: string, requestId: string) {
    return [...this.rows.values()].find((r) => r.storeId === storeId && r.clientRequestId === requestId) ?? null;
  }
  async create(storeId: string, input: NewPurchase) {
    if (this.full) return null;
    const row = { ...input, id: randomUUID(), storeId, costsFrom: input.arrival?.costsFrom ?? null, createdAt: new Date(), updatedAt: new Date(), plan: { leftOut: 0, balanceRule: input.balanceRule }, payments: input.payments.map((p) => ({ ...p, id: randomUUID() })) };
    this.rows.set(row.id, row);
    return { row, created: true };
  }
  async change(storeId: string, id: string, decide: (current: PurchaseRow) => PurchaseChange) {
    const row = await this.find(storeId, id);
    if (!row) return null;
    const next = decide(row);
    const { paymentsLeftOut, ...header } = next.header ?? {};
    Object.assign(row, header);
    if (paymentsLeftOut !== undefined) row.plan = { ...row.plan, leftOut: paymentsLeftOut };
    if (next.lines) row.lines = next.lines;
    for (const p of next.prices ?? []) row.lines = row.lines.map((l, i) => (i === p.line ? { ...l, unitCost: p.unitCost } : l));
    if (next.arrival) row.costsFrom = next.arrival.costsFrom;
    this.lastArrival = next.arrival ?? this.lastArrival;
    if (next.payments) row.payments = next.payments.map((p) => ({ ...p, id: p.id ?? randomUUID() }));
    return row;
  }
}

let repository: FakeRepository;
let service: StockPurchaseService;
beforeEach(async () => {
  repository = new FakeRepository();
  service = new StockPurchaseService(repository as never, () => new Date(`${TODAY}T12:00:00.000Z`), async (_store, _zone, ids, date) => new Map(date === '2026-03-09' ? ids.map((id) => [id, 5]) : []));
  await service.saveTerms(STORE, null, supplierTermsSchema.parse({ supplierName: 'Nile Textiles', depositPercent: 30, balanceDue: 'ON_ARRIVAL', balanceDays: null }));
});

const line = { variantId: VARIANT, title: 'Shirt', units: 10, unitCost: 100 };
const body = { supplierName: 'nile  textiles', orderDate: '2026-03-08', expectedArrivalDate: '2026-03-20', notes: null, lines: [line] };
const create = async (over: Record<string, unknown> = {}) => (await service.create(STORE, null, purchaseCreateSchema.parse({ ...body, status: 'ORDERED', ...over }))).purchase;
const update = (id: string, over: Record<string, unknown> = {}) => service.update(STORE, id, purchaseUpdateSchema.parse({ ...body, ...over }));
const short = (p: PurchaseView) => p.payments.map((x) => [x.label, x.dueDate, x.amount, x.fromTerms]);
const sendBack = (p: PurchaseView) => p.payments.map(({ id, label, dueDate, amount }) => ({ id, label, dueDate, amount }));

describe('creating a purchase', () => {
  it('builds the payments from the supplier terms, whatever the spelling', async () => {
    const p = await create();
    expect(p).toMatchObject({ currency: 'EGP', total: 1000, status: 'ORDERED', lines: [{ lineCost: 1000 }] });
    expect(short(p)).toEqual([['DEPOSIT', '2026-03-08', 300, true], ['BALANCE', '2026-03-20', 700, true]]);
  });

  it('makes up no payment without terms or a known total, and keeps typed ones', async () => {
    expect((await create({ supplierName: 'Someone else' })).payments).toEqual([]);
    const unknown = await create({ lines: [{ ...line, unitCost: null }] });
    expect(unknown).toMatchObject({ total: null, payments: [], lines: [{ unitCost: null, lineCost: null }] });
    expect((await create({ payments: [] })).payments).toEqual([]);
    expect(short(await create({ payments: [{ label: 'OTHER', dueDate: null, amount: 50 }] }))).toEqual([['OTHER', null, 50, false]]);
  });

  it('refuses an order dated after today, but lets a plan be', async () => {
    await expect(create({ orderDate: '2026-03-11' })).rejects.toMatchObject({ statusCode: 400, code: 'PURCHASE_DATE_IN_FUTURE' });
    expect((await create({ status: 'PLANNED', orderDate: '2026-03-15' })).orderDate).toBe('2026-03-15');
  });

  it('refuses a variant of another store', async () => {
    await expect(create({ lines: [{ ...line, variantId: randomUUID() }] })).rejects.toMatchObject({ code: 'PURCHASE_VARIANT_NOT_FOUND' });
    await expect(update((await create()).id, { lines: [{ ...line, variantId: randomUUID() }] })).rejects.toMatchObject({ code: 'PURCHASE_VARIANT_NOT_FOUND' });
  });

  it('answers a repeated request with the first purchase, even when the body differs', async () => {
    const clientRequestId = randomUUID();
    const input = (over = {}) => purchaseCreateSchema.parse({ ...body, status: 'ORDERED', clientRequestId, ...over });
    const first = await service.create(STORE, null, input());
    const again = await service.create(STORE, null, input({ notes: 'other', orderDate: '2026-03-01' }));
    expect(first.created).toBe(true);
    expect(again).toEqual({ purchase: first.purchase, created: false });
    expect((await service.create(randomUUID(), null, input())).created).toBe(true); // another store never matches
  });
});

describe('editing a purchase', () => {
  it('moves untouched terms payments with the order date, sent back or left out', async () => {
    const sent = await create();
    expect(short(await update(sent.id, { orderDate: '2026-03-02', payments: sendBack(sent) }))).toEqual([['DEPOSIT', '2026-03-02', 300, true], ['BALANCE', '2026-03-20', 700, true]]);
    const left = await create();
    expect(short(await update(left.id, { orderDate: '2026-03-02', expectedArrivalDate: '2026-03-25', lines: [{ ...line, units: 20 }] }))).toEqual([['DEPOSIT', '2026-03-02', 600, true], ['BALANCE', '2026-03-25', 1400, true]]);
  });

  it('fixes an edited payment by hand; the other one still follows', async () => {
    const p = await create();
    const [deposit, balance] = sendBack(p);
    const edited = await update(p.id, { payments: [{ ...deposit!, amount: 400 }, balance!] });
    expect(short(edited)).toEqual([['DEPOSIT', '2026-03-08', 400, false], ['BALANCE', '2026-03-20', 600, true]]);
    expect(short(await update(p.id, { orderDate: '2026-03-01', lines: [{ ...line, units: 20 }] }))).toEqual([['DEPOSIT', '2026-03-08', 400, false], ['BALANCE', '2026-03-20', 1600, true]]);
  });

  it('does not touch existing purchases when the supplier terms change', async () => {
    const p = await create();
    await service.saveTerms(STORE, null, supplierTermsSchema.parse({ supplierName: 'NILE TEXTILES', depositPercent: 80, balanceDue: 'ON_ORDER', balanceDays: null }));
    expect(short(await update(p.id, { lines: [{ ...line, units: 20 }] }))).toEqual([['DEPOSIT', '2026-03-08', 600, true], ['BALANCE', '2026-03-20', 1400, true]]);
  });

  it('refuses to change or drop a paid payment until it is unpaid', async () => {
    const p = await create();
    const [deposit, balance] = sendBack(p);
    await service.setPaid(STORE, p.id, deposit!.id, '2026-03-09');
    await expect(update(p.id, { payments: [{ ...deposit!, amount: 1 }, balance!] })).rejects.toMatchObject({ statusCode: 409, code: 'PURCHASE_PAYMENT_PAID' });
    await expect(update(p.id, { payments: [balance!] })).rejects.toMatchObject({ statusCode: 409 });
    await expect(update(p.id, { payments: [] })).rejects.toMatchObject({ statusCode: 409 });
    const kept = await update(p.id, { orderDate: '2026-03-01', payments: [deposit!, balance!] });
    expect(kept.payments[0]).toMatchObject({ dueDate: '2026-03-08', amount: 300, paidDate: '2026-03-09', fromTerms: true });
    // Unpaid again, it follows the purchase again.
    expect((await service.setPaid(STORE, p.id, deposit!.id, null)).payments[0]).toMatchObject({ dueDate: '2026-03-01', paidDate: null });
  });

  it('refuses a payment id that is not on the purchase', async () => {
    const p = await create();
    const other = await create();
    await expect(update(p.id, { payments: [...sendBack(p), sendBack(other)[0]] })).rejects.toMatchObject({ code: 'PURCHASE_PAYMENT_UNKNOWN' });
  });

  it('an empty list removes every payment, and later edits do not build them again', async () => {
    const p = await create();
    expect((await update(p.id, { payments: [] })).payments).toEqual([]);
    expect((await update(p.id, { orderDate: '2026-03-01', lines: [{ ...line, units: 30 }] })).payments).toEqual([]);
  });

  it('is refused on a closed purchase, for another store, and with an order date after today', async () => {
    const p = await create();
    await expect(update(p.id, { orderDate: '2026-03-12' })).rejects.toMatchObject({ code: 'PURCHASE_DATE_IN_FUTURE' });
    await expect(service.update(randomUUID(), p.id, purchaseUpdateSchema.parse(body))).rejects.toMatchObject({ statusCode: 404 });
    await service.setStatus(STORE, p.id, { status: 'CANCELLED' });
    await expect(update(p.id)).rejects.toMatchObject({ statusCode: 409, code: 'PURCHASE_CLOSED' });
  });
});

describe('status and payments', () => {
  it('ordering a plan sets the order date and moves the deposit', async () => {
    const p = await create({ status: 'PLANNED', orderDate: '2026-03-15' });
    const ordered = await service.setStatus(STORE, p.id, { status: 'ORDERED' });
    expect(ordered).toMatchObject({ status: 'ORDERED', orderDate: TODAY });
    expect(ordered.payments[0]).toMatchObject({ label: 'DEPOSIT', dueDate: TODAY });
  });

  it('receiving fills the balance date and keeps the purchase payable', async () => {
    const p = await create({ expectedArrivalDate: null });
    expect(p.payments[1]!.dueDate).toBeNull();
    const received = await service.setStatus(STORE, p.id, { status: 'RECEIVED', date: '2026-03-09' });
    expect(received).toMatchObject({ status: 'RECEIVED', receivedDate: '2026-03-09', orderDate: '2026-03-08' });
    expect(received.payments[1]!.dueDate).toBe('2026-03-09');
    expect((await service.setPaid(STORE, p.id, received.payments[1]!.id, TODAY)).payments[1]!.paidDate).toBe(TODAY);
  });

  it('a plan received directly gets an order date no later than its arrival', async () => {
    const p = await create({ status: 'PLANNED', orderDate: '2026-03-15' });
    expect(await service.setStatus(STORE, p.id, { status: 'RECEIVED' })).toMatchObject({ orderDate: TODAY, receivedDate: TODAY });
  });

  it('refuses dates after today, a wrong order of dates and a change that is not allowed', async () => {
    const p = await create();
    await expect(service.setStatus(STORE, p.id, { status: 'RECEIVED', date: '2026-03-11' })).rejects.toMatchObject({ code: 'PURCHASE_DATE_IN_FUTURE' });
    await expect(service.setStatus(STORE, p.id, { status: 'RECEIVED', date: '2026-03-07' })).rejects.toMatchObject({ code: 'PURCHASE_RECEIVED_BEFORE_ORDER' });
    await expect(service.setStatus(STORE, p.id, { status: 'PLANNED' })).rejects.toMatchObject({ statusCode: 409, code: 'PURCHASE_STATUS_NOT_ALLOWED' });
    await expect(service.setPaid(STORE, p.id, p.payments[0]!.id, '2026-03-11')).rejects.toMatchObject({ code: 'PURCHASE_DATE_IN_FUTURE' });
    await expect(service.setPaid(STORE, p.id, randomUUID(), TODAY)).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('request bodies', () => {
  it('reject unknown fields, wrong dates, no lines and an arrival before the order', () => {
    const base = { ...body, status: 'ORDERED' };
    for (const bad of [{ ...base, storeId: STORE }, { ...base, orderDate: '2026-02-30' }, { ...base, lines: [] }, { ...base, expectedArrivalDate: '2026-03-01' }, { ...base, status: 'CANCELLED' }, { ...base, lines: [{ ...line, units: 0 }] }, { ...base, clientRequestId: 'x' }])
      expect(purchaseCreateSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(purchaseUpdateSchema.safeParse(base).success).toBe(false); // the status has its own route
  });

  it('terms need the days only when the balance waits for them', () => {
    const base = { supplierName: 'A', depositPercent: 30, balanceDays: null };
    expect(supplierTermsSchema.safeParse({ ...base, balanceDue: 'DAYS_AFTER_ARRIVAL' }).success).toBe(false);
    expect(supplierTermsSchema.parse({ ...base, balanceDue: 'ON_ORDER', balanceDays: 9 }).balanceDays).toBeNull();
    expect(supplierTermsSchema.safeParse({ ...base, balanceDue: 'ON_ORDER', depositPercent: 101 }).success).toBe(false);
  });
});

describe('variants per supplier', () => {
  it('follows the planning rule: variant, then product, then store default', () => {
    const counts = countVariantsBySupplier({
      defaultSupplier: 'Default Co',
      totalVariants: 10,
      variantsByProduct: new Map([['p1', 4]]),
      overrides: [
        { productId: 'p1', variantId: null, variantProductId: null, supplierName: 'Nile' },
        { productId: null, variantId: 'v1', variantProductId: 'p1', supplierName: 'Delta' },
        { productId: null, variantId: 'v9', variantProductId: 'p9', supplierName: 'nile ' },
      ],
    });
    expect(Object.fromEntries([...counts].map(([key, v]) => [key, v.variants]))).toEqual({ delta: 1, nile: 4, 'default co': 5 });
  });
});

describe('nothing to pay, or not known what to pay', () => {
  const marker = (id: string) => repository.rows.get(id)!.paymentsDeclined;

  it('remembers an explicit empty list, clears it when payments are saved, and never answers it', async () => {
    const unknown = await create({ lines: [{ ...line, unitCost: null }] });
    expect(marker(unknown.id)).toBe(false);
    const none = await create({ payments: [] });
    expect(marker(none.id)).toBe(true);
    expect(none).not.toHaveProperty('paymentsDeclined');
    await update(none.id, { notes: 'x' });
    expect(marker(none.id)).toBe(true);
    await update(none.id, { payments: [{ label: 'OTHER', dueDate: null, amount: 5 }] });
    expect(marker(none.id)).toBe(false);
    await update(none.id, { payments: [] });
    expect(marker(none.id)).toBe(true);
  });
});

describe('a total raised after everything was paid', () => {
  it('leaves the rest owed on the purchase', async () => {
    const p = await create();
    for (const x of p.payments) await service.setPaid(STORE, p.id, x.id, TODAY);
    const raised = await update(p.id, { lines: [{ ...line, units: 15 }] });
    expect(raised.payments.map((x) => [x.label, x.amount, x.paidDate, x.fromTerms])).toEqual([['DEPOSIT', 300, TODAY, true], ['BALANCE', 700, TODAY, true], ['BALANCE', 500, null, true]]);
    expect((await update(p.id)).payments).toHaveLength(2);
  });
});

describe('limits', () => {
  it('answers 409 when the store has too many open purchases, but a repeated request still gets its purchase', async () => {
    const clientRequestId = randomUUID();
    const first = await create({ clientRequestId });
    repository.full = true;
    await expect(create()).rejects.toMatchObject({ statusCode: 409, code: 'PURCHASE_LIMIT_REACHED' });
    expect(await create({ clientRequestId })).toEqual(first);
  });

  it('refuses a total above 1e12 on create and edit, also when another cost is unknown', () => {
    const big = { ...line, units: 1_000_000, unitCost: 1_000_000 };
    const ok = (lines: unknown[]) => [purchaseCreateSchema.safeParse({ ...body, status: 'ORDERED', lines }).success, purchaseUpdateSchema.safeParse({ ...body, lines }).success];
    expect(ok([big])).toEqual([true, true]); // exactly 1e12
    expect(ok([big, line])).toEqual([false, false]);
    expect(ok([big, line, { ...line, unitCost: null }])).toEqual([false, false]);
  });

  it('refuses dates outside 2000 to 2100', () => {
    const ok = (orderDate: string) => purchaseCreateSchema.safeParse({ ...body, status: 'PLANNED', expectedArrivalDate: null, orderDate }).success;
    expect(['1999-12-31', '2000-01-01', '2100-12-31', '2101-01-01'].map(ok)).toEqual([false, true, true, false]);
  });
});

describe('editing the payments alone', () => {
  const pay = (id: string, payments: unknown[]) => service.updatePayments(STORE, id, purchasePaymentsSchema.parse({ payments }));

  it('works on a received purchase, and what is left out stays out through later changes', async () => {
    const p = await create();
    // 1,000 on 30% / 70%: the merchant removes the balance.
    expect(short(await pay(p.id, sendBack(p).slice(0, 1)))).toEqual([['DEPOSIT', '2026-03-08', 300, true]]);
    expect(short(await update(p.id, { lines: [{ ...line, units: 20 }] }))).toEqual([['DEPOSIT', '2026-03-08', 600, true], ['BALANCE', '2026-03-20', 700, true]]);
    expect(short(await update(p.id))).toEqual([['DEPOSIT', '2026-03-08', 300, true]]);
    const received = await service.setStatus(STORE, p.id, { status: 'RECEIVED', date: TODAY });
    expect(short(received)).toEqual([['DEPOSIT', '2026-03-08', 300, true]]);
    const typed = await pay(p.id, [...sendBack(received), { label: 'OTHER', dueDate: '2026-04-01', amount: 50 }]);
    expect(short(typed)).toEqual([['DEPOSIT', '2026-03-08', 300, true], ['OTHER', '2026-04-01', 50, false]]);
    await expect(update(p.id)).rejects.toMatchObject({ code: 'PURCHASE_CLOSED', statusCode: 409 });
  });

  it('answers what was not known on a received purchase', async () => {
    const p = await create({ supplierName: null });
    await service.setStatus(STORE, p.id, { status: 'RECEIVED', date: TODAY });
    expect(repository.rows.get(p.id)).toMatchObject({ payments: [], paymentsDeclined: false });
    await pay(p.id, []);
    expect(repository.rows.get(p.id)).toMatchObject({ paymentsDeclined: true });
    await pay(p.id, [{ label: 'OTHER', dueDate: null, amount: 1000 }]);
    expect(repository.rows.get(p.id)).toMatchObject({ paymentsDeclined: false, plan: { leftOut: 0 } });
  });

  it('refuses a cancelled purchase, a paid payment, an unknown id and any other field', async () => {
    const p = await create();
    await service.setPaid(STORE, p.id, p.payments[0]!.id, '2026-03-09');
    await expect(pay(p.id, sendBack(p).slice(1))).rejects.toMatchObject({ code: 'PURCHASE_PAYMENT_PAID', statusCode: 409 });
    await expect(pay(p.id, [...sendBack(p), { id: randomUUID(), label: 'OTHER', dueDate: null, amount: 1 }])).rejects.toMatchObject({ code: 'PURCHASE_PAYMENT_UNKNOWN', statusCode: 400 });
    expect(purchasePaymentsSchema.safeParse({ payments: [], notes: 'x' }).success).toBe(false);
    await service.setStatus(STORE, p.id, { status: 'CANCELLED' });
    await expect(pay(p.id, sendBack(p))).rejects.toMatchObject({ code: 'PURCHASE_CLOSED', statusCode: 409 });
    await expect(service.updatePayments(randomUUID(), p.id, { payments: [] })).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('paymentsDifference: the total less every payment', () => {
  const differenceOf = async (over: Record<string, unknown>) => (await create(over)).paymentsDifference;
  const typed = (...amounts: number[]) => ({ payments: amounts.map((amount) => ({ label: 'OTHER', dueDate: null, amount })) });
  const unknownCost = { lines: [{ ...line, unitCost: null }] };

  it('is 0 when they add up, above 0 for a part without a payment, below 0 for payments above the total', async () => {
    expect(await differenceOf({})).toBe(0);
    expect(await differenceOf(typed(300, 450.55))).toBe(249.45);
    expect(await differenceOf(typed(300, 800))).toBe(-100);
  });

  it('is null without a known total, or without payments nobody decided on, and the whole total when there is nothing to pay', async () => {
    expect(await differenceOf({ ...unknownCost, ...typed(300) })).toBeNull();
    expect(await differenceOf({ supplierName: 'No terms' })).toBeNull();
    expect(await differenceOf({ payments: [] })).toBe(1000);
    expect(await differenceOf({ ...unknownCost, payments: [] })).toBeNull();
  });

  it('counts paid payments, and is in every answer', async () => {
    const p = await create();
    expect((await service.setPaid(STORE, p.id, p.payments[0]!.id, TODAY)).paymentsDifference).toBe(0);
    // Received, then the balance of 700 lowered to 500: 200 has no payment, and it stays out.
    await service.setStatus(STORE, p.id, { status: 'RECEIVED', date: TODAY });
    const [deposit, balance] = sendBack(p);
    const edited = await service.updatePayments(STORE, p.id, purchasePaymentsSchema.parse({ payments: [deposit, { ...balance, amount: 500 }] }));
    expect(edited.payments.map((x) => x.amount)).toEqual([300, 500]);
    expect(edited.paymentsDifference).toBe(200);
    expect((await service.get(STORE, p.id)).paymentsDifference).toBe(200);
  });
});

describe('a new total and payments in one save', () => {
  const units = (n: number) => ({ lines: [{ ...line, units: n }] });
  it('keeps a rise', async () => {
    const p = await create();
    const [deposit, balance] = sendBack(p);
    // 1,000 to 1,500, balance moved to 1 April: 450 + 700, and 350 more on arrival.
    const risen = await update(p.id, { ...units(15), payments: [deposit, { ...balance, dueDate: '2026-04-01' }] });
    expect(short(risen)).toEqual([['DEPOSIT', '2026-03-08', 450, true], ['BALANCE', '2026-04-01', 700, false], ['BALANCE', '2026-03-20', 350, true]]);
    expect(risen.paymentsDifference).toBe(0);
  });

  it('keeps a fall', async () => {
    const p = await create();
    const [deposit, balance] = sendBack(p);
    const fallen = await update(p.id, { ...units(8), payments: [{ ...deposit, amount: 240 }, { ...balance, amount: 560 }] });
    expect([fallen.payments.map((x) => x.amount), fallen.paymentsDifference]).toEqual([[240, 560], 0]);
    const back = await update(p.id, units(10));
    expect([back.payments.map((x) => x.amount), back.paymentsDifference]).toEqual([[240, 560, 200], 0]);
  });
});

describe('freight, customs and the cost of a unit', () => {
  const costs = (id: string, input: object) => service.setCosts(STORE, id, purchaseCostsSchema.parse(input));

  it('adds freight and customs to the total and to one unit, and asks a deposit on the goods alone', async () => {
    const p = await create({ freightAmount: 60, customsAmount: 40 });
    expect(p).toMatchObject({ goodsTotal: 1000, total: 1100, freightAmount: 60, customsAmount: 40, setsProductCost: false, canSetProductCost: true, lines: [{ unitCost: 100, landedUnitCost: 110 }] });
    expect(short(p).map((x) => x[2])).toEqual([300, 800]);
  });

  it('keeps them in an edit that does not send them, and takes them off when asked', async () => {
    const p = await create({ freightAmount: 60, customsAmount: 40 });
    expect((await update(p.id)).total).toBe(1100);
    expect(await update(p.id, { customsAmount: null })).toMatchObject({ total: 1060, customsAmount: null });
  });

  it('counts from the day it arrived, with the stock of the evening before', async () => {
    const p = await create();
    expect(await service.setStatus(STORE, p.id, { status: 'RECEIVED' })).toMatchObject({ setsProductCost: true });
    expect(repository.lastArrival).toMatchObject({ costsFrom: new Date(`${TODAY}T00:00:00.000Z`), stockBefore: new Map([[VARIANT, 5]]) });
    expect(await create({ status: 'RECEIVED', orderDate: TODAY, expectedArrivalDate: null })).toMatchObject({ setsProductCost: true });
  });

  it('takes the bills that come after the goods, and what is left to pay follows', async () => {
    const p = await create({ lines: [{ ...line, unitCost: null }] });
    await service.setStatus(STORE, p.id, { status: 'RECEIVED' });
    expect(await service.get(STORE, p.id)).toMatchObject({ total: null, setsProductCost: false, canSetProductCost: true });
    const after = await costs(p.id, { freightAmount: 50, prices: [{ line: 0, unitCost: 100 }] });
    expect(after).toMatchObject({ total: 1050, setsProductCost: true, lines: [{ unitCost: 100, landedUnitCost: 105 }] });
  });

  it('refuses a price of a line that is not there, an empty change, VAT above the total and a cancelled order', async () => {
    const p = await create({ freightAmount: 100, vatAmount: 1050 });
    await expect(costs(p.id, { prices: [{ line: 1, unitCost: 5 }] })).rejects.toMatchObject({ code: 'PURCHASE_LINE_NOT_FOUND' });
    await expect(costs(p.id, { freightAmount: 0 })).rejects.toMatchObject({ statusCode: 400 });
    for (const input of [{}, { prices: [] }, { freightAmount: -1 }, { prices: [{ line: 0, unitCost: 1 }, { line: 0, unitCost: 2 }] }]) expect(purchaseCostsSchema.safeParse(input).success).toBe(false);
    await service.setStatus(STORE, p.id, { status: 'CANCELLED' });
    await expect(costs(p.id, { freightAmount: 120 })).rejects.toMatchObject({ code: 'PURCHASE_CLOSED' });
  });
});
