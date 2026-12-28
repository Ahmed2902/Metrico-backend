import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { StockPurchaseRepository } from '../../../src/modules/inventory/purchase.repository.js';
import { purchaseCreateSchema, purchaseUpdateSchema, supplierTermsSchema } from '../../../src/modules/inventory/purchase.schema.js';
import { StockPurchaseService } from '../../../src/modules/inventory/purchase.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const service = new StockPurchaseService(undefined, () => new Date('2026-03-10T12:00:00.000Z'));
const repository = new StockPurchaseRepository();

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Buying', myshopifyDomain: `buy-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${unique}`, title: 'Shirt', status: 'ACTIVE' } });
  const variant = (key: string) => prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `v-${key}-${unique}`, title: key } });
  const [small, large] = [await variant('Small'), await variant('Large')];
  await service.saveTerms(store.id, null, supplierTermsSchema.parse({ supplierName: 'Nile Textiles', depositPercent: 30, balanceDue: 'ON_ARRIVAL', balanceDays: null }));
  return { storeId: store.id, product, small, large };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.stockPurchase.deleteMany({ where: { storeId } });
    await prisma.supplierTerms.deleteMany({ where: { storeId } });
    await prisma.inventoryPlanningOverride.deleteMany({ where: { storeId } });
    await prisma.productVariant.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

const body = (variantId: string, over: Record<string, unknown> = {}) => ({ supplierName: 'Nile Textiles', orderDate: '2026-03-08', expectedArrivalDate: '2026-03-20', notes: null, lines: [{ variantId, title: 'Shirt', units: 10, unitCost: 12.345678 }], ...over });
const creation = (variantId: string, over: Record<string, unknown> = {}) => purchaseCreateSchema.parse({ ...body(variantId), status: 'ORDERED', ...over });

describeDatabase('Stock purchases with a real database', () => {
  it('stores a purchase with its lines and payments, and reads it back the same', async () => {
    const s = await setup();
    const { purchase, created } = await service.create(s.storeId, null, creation(s.small.id));
    expect(created).toBe(true);
    expect(purchase).toMatchObject({ currency: 'EGP', total: 123.46, lines: [{ unitCost: 12.345678 }] });
    expect(purchase.payments.map((p) => [p.label, p.dueDate, p.amount])).toEqual([['DEPOSIT', '2026-03-08', 37.04], ['BALANCE', '2026-03-20', 86.42]]);
    expect(await service.get(s.storeId, purchase.id)).toEqual(purchase);
    expect((await service.list(s.storeId, { page: 1, limit: 10, status: 'ORDERED' })).items).toEqual([purchase]);
    expect((await service.list(s.storeId, { page: 1, limit: 10, status: 'PLANNED' })).pagination.total).toBe(0);
  });

  it('takes stock that is bought, here and paid in one step, and its details can change afterwards', async () => {
    const s = await setup();
    const input = creation(s.small.id, { status: 'RECEIVED', supplierName: 'Cairo Denim', expectedArrivalDate: null, notes: 'Light blue', lines: [{ variantId: null, title: 'Striped jeans', units: 60, unitCost: 10 }], payments: [{ label: 'OTHER', dueDate: '2026-03-08', amount: 600, paidDate: '2026-03-08' }] });
    const { purchase } = await service.create(s.storeId, null, input);
    expect(purchase).toMatchObject({ status: 'RECEIVED', receivedDate: '2026-03-08', notes: 'Light blue', total: 600, payments: [{ amount: 600, paidDate: '2026-03-08' }] });
    expect(await service.setNotes(s.storeId, purchase.id, 'Light blue with white stripes')).toMatchObject({ notes: 'Light blue with white stripes', status: 'RECEIVED' });
    expect((await service.setNotes(s.storeId, purchase.id, '')).notes).toBeNull();
    const other = await setup();
    await expect(service.setNotes(other.storeId, purchase.id, 'x')).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.create(s.storeId, null, { ...input, receivedDate: '2026-03-11' })).rejects.toMatchObject({ code: 'PURCHASE_DATE_IN_FUTURE' });
    await expect(service.create(s.storeId, null, { ...input, receivedDate: '2026-03-07' })).rejects.toMatchObject({ code: 'PURCHASE_RECEIVED_BEFORE_ORDER' });
    expect(purchaseCreateSchema.safeParse({ ...body(s.small.id), status: 'ORDERED', receivedDate: '2026-03-08' }).success).toBe(false);
  });

  it('finds the purchases of a month: ordered in it, paid or due in it, and with a late payment', async () => {
    const [s, other] = [await setup(), await setup()];
    const make = async (orderDate: string, payments: object[], status = 'ORDERED') => (await service.create(s.storeId, null, creation(s.small.id, { status, orderDate, expectedArrivalDate: null, payments }))).purchase.id;
    const pay = (dueDate: string, paidDate: string | null = null) => ({ label: 'OTHER', dueDate, amount: 5, paidDate });
    const ordered = await make('2026-03-02', []);
    const due = await make('2026-01-05', [pay('2026-03-20')]);
    const late = await make('2026-01-06', [pay('2026-02-01')]);
    const planned = await make('2026-01-07', [pay('2026-02-01')], 'PLANNED');
    const paidBefore = await make('2026-01-08', [pay('2026-02-01', '2026-02-01')]);
    await service.create(other.storeId, null, creation(other.small.id));
    const ids = async (alsoLate: boolean) => (await service.touching(s.storeId, '2026-03-01', '2026-03-31', alsoLate)).map((p) => p.id).sort();
    expect(await ids(false)).toEqual([ordered, due].sort());
    expect(await ids(true)).toEqual([ordered, due, late].sort());
    expect((await service.touching(s.storeId, '2026-02-01', '2026-02-28', false)).map((p) => p.id).sort()).toEqual([late, planned, paidBefore].sort());
    await service.setStatus(s.storeId, ordered, { status: 'CANCELLED' });
    expect(await ids(false)).toEqual([due]);
  });

  it('keeps every read and write inside the store', async () => {
    const [mine, theirs] = [await setup(), await setup()];
    const { purchase } = await service.create(mine.storeId, null, creation(mine.small.id));
    await expect(service.create(mine.storeId, null, creation(theirs.small.id))).rejects.toMatchObject({ code: 'PURCHASE_VARIANT_NOT_FOUND' });
    await expect(service.get(theirs.storeId, purchase.id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.update(theirs.storeId, purchase.id, purchaseUpdateSchema.parse(body(theirs.small.id)))).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.setStatus(theirs.storeId, purchase.id, { status: 'CANCELLED' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.setPaid(theirs.storeId, purchase.id, purchase.payments[0]!.id, '2026-03-10')).rejects.toMatchObject({ statusCode: 404 });
    expect(await repository.unitsOnOrder(theirs.storeId, [mine.small.id])).toEqual(new Map());
    expect(await service.hasAny(theirs.storeId)).toBe(false);
    expect(await service.outstanding(theirs.storeId)).toEqual([]);
    expect((await service.get(mine.storeId, purchase.id)).status).toBe('ORDERED');
  });

  it('two requests with one id at the same moment make one purchase; another store’s id is never matched', async () => {
    const [s, other] = [await setup(), await setup()];
    const clientRequestId = randomUUID();
    const results = await Promise.all(Array.from({ length: 4 }, (_, i) => service.create(s.storeId, null, creation(s.small.id, { clientRequestId, notes: `try ${i}` }))));
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.purchase.id)).size).toBe(1);
    expect(await prisma.stockPurchase.count({ where: { storeId: s.storeId } })).toBe(1);
    expect(await prisma.stockPurchaseLine.count({ where: { storeId: s.storeId } })).toBe(1);
    expect((await service.create(other.storeId, null, creation(other.small.id, { clientRequestId }))).created).toBe(true);
    await service.create(s.storeId, null, creation(s.small.id));
    await service.create(s.storeId, null, creation(s.small.id)); // no id: never matched to each other
    expect(await prisma.stockPurchase.count({ where: { storeId: s.storeId } })).toBe(3);
  });

  it('a payment marked paid while an edit runs is never lost or changed', async () => {
    const s = await setup();
    const { purchase } = await service.create(s.storeId, null, creation(s.small.id));
    const deposit = purchase.payments[0]!;
    const list = purchase.payments.map(({ id, label, dueDate, amount }) => ({ id, label, dueDate, amount }));
    const edit = purchaseUpdateSchema.parse(body(s.small.id, { payments: [{ ...list[0]!, amount: 1 }, list[1]!] }));
    const [paid, edited] = await Promise.allSettled([service.setPaid(s.storeId, purchase.id, deposit.id, '2026-03-10'), service.update(s.storeId, purchase.id, edit)]);
    expect(paid.status).toBe('fulfilled');
    const after = (await service.get(s.storeId, purchase.id)).payments.find((p) => p.id === deposit.id)!;
    expect(after.paidDate).toBe('2026-03-10');
    // Either the edit came first and the edited amount was paid, or it came second and was refused.
    expect(after.amount).toBe(edited.status === 'fulfilled' ? 1 : deposit.amount);
  });

  it('keeps payment ids through an edit, replaces the lines, and rolls a refused edit back whole', async () => {
    const s = await setup();
    const { purchase } = await service.create(s.storeId, null, creation(s.small.id));
    const lines = [{ variantId: s.large.id, title: 'Large', units: 4, unitCost: 50 }, { variantId: null, title: 'Bags', units: 1, unitCost: 10 }];
    const edited = await service.update(s.storeId, purchase.id, purchaseUpdateSchema.parse(body(s.small.id, { lines })));
    expect(edited.lines.map((l) => l.title)).toEqual(['Large', 'Bags']);
    expect(edited.payments.map((p) => [p.id, p.amount])).toEqual([[purchase.payments[0]!.id, 63], [purchase.payments[1]!.id, 147]]);
    await service.setPaid(s.storeId, purchase.id, purchase.payments[0]!.id, '2026-03-10');
    await expect(service.update(s.storeId, purchase.id, purchaseUpdateSchema.parse(body(s.small.id, { payments: [] })))).rejects.toMatchObject({ statusCode: 409 });
    expect((await service.get(s.storeId, purchase.id)).lines).toHaveLength(2);
  });

  it('counts units on planned and ordered purchases only, and lists what is still to pay', async () => {
    const s = await setup();
    const make = async (over = {}) => (await service.create(s.storeId, null, creation(s.small.id, over))).purchase;
    await make({ status: 'PLANNED', orderDate: '2026-03-18' });
    await make({ expectedArrivalDate: '2026-03-15' });
    const received = await make();
    await service.setStatus(s.storeId, received.id, { status: 'RECEIVED' });
    const cancelled = await make();
    await service.setStatus(s.storeId, cancelled.id, { status: 'CANCELLED' });
    expect(await repository.unitsOnOrder(s.storeId, [s.small.id, s.large.id])).toEqual(new Map([[s.small.id, { ordered: 10, planned: 10, expectedArrivalDate: '2026-03-15' }]]));
    expect((await service.outstanding(s.storeId)).map((p) => p.status).sort()).toEqual(['ORDERED', 'PLANNED', 'RECEIVED']);
    for (const p of received.payments) await service.setPaid(s.storeId, received.id, p.id, '2026-03-10');
    expect((await service.outstanding(s.storeId)).map((p) => p.status).sort()).toEqual(['ORDERED', 'PLANNED']);
  });

  it('counts variants per supplier and updates the terms of one supplier in place', async () => {
    const s = await setup();
    await prisma.inventoryPlanningOverride.create({ data: { storeId: s.storeId, productId: s.product.id, supplierName: 'nile textiles' } });
    await prisma.inventoryPlanningOverride.create({ data: { storeId: s.storeId, variantId: s.large.id, supplierName: 'Delta' } });
    await service.saveTerms(s.storeId, null, supplierTermsSchema.parse({ supplierName: 'NILE  Textiles', depositPercent: 50, balanceDue: 'DAYS_AFTER_ARRIVAL', balanceDays: 14 }));
    const { suppliers } = await service.suppliers(s.storeId);
    expect(suppliers.map((x) => [x.supplierName, x.variants, x.terms?.depositPercent ?? null])).toEqual([['Delta', 1, null], ['NILE Textiles', 1, 50]]);
  });

  it('stops at 500 open purchases, also for simultaneous creates, and still answers a repeated request', async () => {
    const s = await setup();
    const clientRequestId = randomUUID();
    const first = await service.create(s.storeId, null, creation(s.small.id, { clientRequestId }));
    await prisma.stockPurchase.createMany({ data: Array.from({ length: 498 }, () => ({ storeId: s.storeId, status: 'PLANNED' as const, orderDate: '2026-03-01', currencyCode: 'EGP' })) });
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => service.create(s.storeId, null, creation(s.small.id))));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject({ statusCode: 409, code: 'PURCHASE_LIMIT_REACHED' });
    expect(await service.create(s.storeId, null, creation(s.small.id, { clientRequestId }))).toEqual({ purchase: first.purchase, created: false });
  });

  it('keeps the difference between no payments and unknown payments, and reads only what is due', async () => {
    const s = await setup();
    await service.create(s.storeId, null, creation(s.small.id, { payments: [] }));
    await service.create(s.storeId, null, creation(s.small.id, { supplierName: 'Someone else' }));
    await service.create(s.storeId, null, creation(s.small.id));
    expect((await service.outstanding(s.storeId)).map((p) => [p.payments.length, p.paymentsDeclined])).toEqual([[0, true], [0, false], [2, false]]);
    expect((await repository.paymentsDue(s.storeId, '2026-03-17')).map((p) => p.payments.map((x) => x.dueDate))).toEqual([['2026-03-08']]);
  });

  it('remembers what the merchant left out, on a received purchase too, and keeps an unknown one until it is answered', async () => {
    const s = await setup();
    const purchase = (await service.create(s.storeId, null, creation(s.small.id))).purchase;
    const total = purchase.total!;
    const [deposit] = purchase.payments;
    await service.setStatus(s.storeId, purchase.id, { status: 'RECEIVED' });
    const only = { id: deposit!.id, label: deposit!.label, dueDate: deposit!.dueDate, amount: deposit!.amount };
    const edited = await service.updatePayments(s.storeId, purchase.id, { payments: [only] });
    expect(edited.payments.map((p) => [p.id, p.amount])).toEqual([[deposit!.id, deposit!.amount]]);
    expect(Number((await prisma.stockPurchase.findUniqueOrThrow({ where: { id: purchase.id } })).paymentsLeftOut)).toBeCloseTo(total - deposit!.amount, 2);
    // Paid and unpaid again: the removed balance does not come back.
    await service.setPaid(s.storeId, purchase.id, deposit!.id, '2026-03-10');
    expect((await service.setPaid(s.storeId, purchase.id, deposit!.id, null)).payments).toHaveLength(1);
    await service.setPaid(s.storeId, purchase.id, deposit!.id, '2026-03-10');

    const unknown = (await service.create(s.storeId, null, creation(s.small.id, { supplierName: 'Someone else' }))).purchase;
    await service.setStatus(s.storeId, unknown.id, { status: 'RECEIVED' });
    expect((await service.outstanding(s.storeId)).map((p) => p.id)).toEqual([unknown.id]);
    await service.updatePayments(s.storeId, unknown.id, { payments: [] });
    expect(await service.outstanding(s.storeId)).toEqual([]);
  });
});
