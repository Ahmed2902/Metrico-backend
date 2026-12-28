import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { VatService } from '../../../src/modules/business-performance/vat.service.js';
import { expenseService } from '../../../src/modules/costs/index.js';
import { stockPurchaseService } from '../../../src/modules/inventory/index.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const service = new VatService(undefined, undefined, undefined, undefined, undefined, undefined, undefined, () => new Date('2026-03-20T09:00:00Z'));

async function createStore() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Vat', myshopifyDomain: `vat-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  await prisma.storeFeatureFlag.create({ data: { storeId: store.id, key: 'expenses', enabled: true } });
  return store.id;
}
const order = (storeId: string, at: string, over: Record<string, unknown> = {}) =>
  prisma.order.create({
    data: {
      storeId, shopifyOrderId: randomUUID(), name: at, shopifyCreatedAt: new Date(at), currencyCode: 'EGP', taxesIncluded: true, currentTotalAmount: 114, currentTotalTaxAmount: 14, currentShippingAmount: 0,
      lineItems: { create: [{ shopifyLineItemId: randomUUID(), title: 'Shirt', quantity: 1, currentQuantity: 1, originalUnitPrice: 114, originalTotal: 114, discountedTotal: 114, discountedUnitPriceAfterAllDiscounts: 114, totalDiscount: 0, discountAllocations: [], taxLines: [{ title: 'VAT', ratePercentage: 14, priceSet: { shopMoney: { amount: '14.00', currencyCode: 'EGP' } } }] }] },
      ...over,
    },
  });

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.orderLineItem.deleteMany({ where: { order: { storeId } } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.stockPurchase.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('VAT with a real database', () => {
  it('counts the orders of the month in the store timezone, without tests, cancelled ones, other currencies and other stores', async () => {
    const [storeId, other] = [await createStore(), await createStore()];
    await order(storeId, '2026-02-28T23:30:00Z'); // 1 March in Cairo
    await order(storeId, '2026-02-28T12:00:00Z');
    await order(storeId, '2026-03-10T10:00:00Z');
    await order(storeId, '2026-03-10T10:00:00Z', { isTest: true });
    await order(storeId, '2026-03-10T10:00:00Z', { cancelledAt: new Date('2026-03-11T10:00:00Z') });
    await order(storeId, '2026-03-10T10:00:00Z', { currencyCode: 'USD' });
    await order(other, '2026-03-10T10:00:00Z');
    const answer = await service.read(storeId, { month: '2026-03' });
    expect(answer.collected).toMatchObject({ amount: 28, orders: 2, unreadOrders: 0, otherCurrencyOrders: 1, byRate: { rates: [{ title: 'VAT', rate: 14, sales: 200, vat: 28 }], notSplit: null } });
    expect(answer.paid).toMatchObject({ amount: null, missing: ['NOTHING_RECORDED'] });
    expect(answer.difference).toBeNull();

    await order(storeId, '2026-03-11T10:00:00Z', { currentTotalTaxAmount: null });
    expect((await service.read(storeId, {})).collected).toMatchObject({ amount: null, knownAmount: 28, unreadOrders: 1 });
    expect((await service.months(storeId, {})).months.map((m) => [m.month, m.collected.amount, m.collected.knownAmount])).toEqual([['2026-02', 14, 14], ['2026-03', null, 28]]);
    await expect(service.read(storeId, { month: '2026-04' })).rejects.toMatchObject({ code: 'VAT_BAD_MONTH' });
  });

  it('adds up expenses, received purchases and invoices, and says what does not say its VAT', async () => {
    const [storeId, other] = [await createStore(), await createStore()];
    await order(storeId, '2026-02-10T10:00:00Z', { currentTotalTaxAmount: 50 });
    await order(storeId, '2026-03-10T10:00:00Z', { currentTotalTaxAmount: 50 });
    const group = await prisma.expenseGroup.create({ data: { storeId, name: 'Rent and more', nameKey: 'rent and more', category: 'OPERATIONS' } });
    const base = { kind: 'EXPENSE' as const, groupId: group.id, departmentId: null, paidTo: null, notes: null, coversMonth: 'SAME' as const, startDate: '2026-01-01', endDate: null, trackPayments: false };
    const rent = (await expenseService.create(storeId, null, { ...base, name: 'Rent', amount: 114, repeat: 'MONTHLY', payDay: 5, vatPercent: 14 })).expense;
    expect(rent.vatPercent).toBe(14);
    // Due after today: no bill of this month yet.
    await expenseService.create(storeId, null, { ...base, name: 'Later', amount: 228, repeat: 'MONTHLY', payDay: 28, vatPercent: 14 });
    const power = (await expenseService.create(storeId, null, { ...base, name: 'Power', amount: 57, repeat: 'MONTHLY', payDay: 6 })).expense;
    expect(power.vatPercent).toBeNull();
    const { purchase } = await stockPurchaseService.create(storeId, null, { supplierName: 'Nile', orderDate: '2026-03-01', expectedArrivalDate: null, notes: null, status: 'ORDERED', payments: [], lines: [{ variantId: null, title: 'Cloth', units: 10, unitCost: 11.4 }] });
    await prisma.stockPurchase.update({ where: { id: purchase.id }, data: { status: 'RECEIVED', receivedDate: '2026-03-12' } });

    const before = await service.read(storeId, {});
    expect(before.paid).toMatchObject({ amount: null, knownAmount: 14, missing: ['NOT_SAID'], notSaid: 2 });
    expect(before.paid.expenses.items.map((i) => [i.name, i.vat, i.missing])).toEqual([['Power', null, 'NOT_SAID'], ['Rent', 14, null]]);

    await expect(stockPurchaseService.setVat(storeId, purchase.id, 115)).rejects.toMatchObject({ code: 'PURCHASE_VAT_TOO_HIGH' });
    await expect(stockPurchaseService.setVat(other, purchase.id, 1)).rejects.toMatchObject({ code: 'PURCHASE_NOT_FOUND' });
    expect((await stockPurchaseService.setVat(storeId, purchase.id, 14)).vatAmount).toBe(14);
    expect((await expenseService.patch(storeId, null, power.id, { vatPercent: 10, vatOnTop: true })).vatOnTop).toBe(true);
    expect((await service.read(storeId, {})).paid.expenses.items.find((i) => i.name === 'Power')).toMatchObject({ amount: 57, vat: 5.7, vatOnTop: true });
    await expenseService.patch(storeId, null, power.id, { vatPercent: 0 });
    const requestId = randomUUID();
    const input = { clientRequestId: requestId, date: '2026-03-03', name: 'Ads', vatAmount: 2.5 };
    const { invoice, created } = await service.addInvoice(storeId, null, input);
    expect(created).toBe(true);
    expect(await service.addInvoice(storeId, null, input)).toEqual({ invoice, created: false });
    await expect(service.addInvoice(storeId, null, { ...input, clientRequestId: undefined, date: '2026-03-21' })).rejects.toMatchObject({ code: 'VAT_INVOICE_IN_FUTURE' });

    const after = await service.read(storeId, {});
    expect(after.paid).toMatchObject({ amount: 30.5, missing: [], purchases: { knownAmount: 14 }, invoices: { knownAmount: 2.5 } });
    expect(after.difference).toBe(19.5);
    const months = await service.months(storeId, { from: '2026-01', to: '2026-03' });
    // February has both monthly bills whole: 14 + 28. January is before the first order.
    expect(months.months.map((m) => [m.month, m.paid.amount, m.difference])).toEqual([['2026-02', 42, 8], ['2026-03', 30.5, 19.5]]);
    expect(months.total).toEqual({ collected: { amount: 100, knownAmount: 100 }, paid: { amount: 72.5, knownAmount: 72.5 }, difference: 27.5 });

    await expect(service.removeInvoice(other, null, invoice.id)).rejects.toMatchObject({ code: 'VAT_INVOICE_NOT_FOUND' });
    await service.removeInvoice(storeId, null, invoice.id);
    await expect(service.removeInvoice(storeId, null, invoice.id)).rejects.toMatchObject({ code: 'VAT_INVOICE_NOT_FOUND' });
    expect((await service.read(storeId, {})).difference).toBe(22);
    expect(await prisma.vatInvoice.count({ where: { storeId } })).toBe(1);
  });

  it('puts the VAT the merchant said on top of the ad spend, per platform', async () => {
    const storeId = await createStore();
    await order(storeId, '2026-03-02T10:00:00Z');
    const bills = [{ provider: 'META', spend: 200, complete: true }, { provider: 'TIKTOK', spend: 50, complete: true }];
    const withAds = new VatService(undefined, undefined, undefined, undefined, undefined, undefined, undefined, () => new Date('2026-03-20T09:00:00Z'), { saleIds: async () => null, adBills: async () => bills } as never);
    const before = await withAds.read(storeId, {});
    expect(before.adBills).toEqual([{ provider: 'META', name: 'Meta ads', vatPercent: null }, { provider: 'TIKTOK', name: 'TikTok ads', vatPercent: null }]);
    expect(before.paid).toMatchObject({ amount: null, missing: ['NOT_SAID'] });
    expect(before.paid.notIncluded).not.toContain('AD_PLATFORMS');
    await withAds.setAdVat(storeId, { provider: 'META', vatPercent: 14 });
    await withAds.setAdVat(storeId, { provider: 'TIKTOK', vatPercent: 5 });
    await withAds.setAdVat(storeId, { provider: 'TIKTOK', vatPercent: 0 });
    const after = await withAds.read(storeId, {});
    expect(after.adBills.map((b) => b.vatPercent)).toEqual([14, 0]);
    expect(after.paid).toMatchObject({ amount: 28, missing: [], ads: { knownAmount: 28 } });
    // An invoice for the same bill takes its place: never both.
    await withAds.addInvoice(storeId, null, { date: '2026-03-03', name: 'Facebook invoice', vatAmount: 30 });
    expect((await withAds.read(storeId, {})).paid).toMatchObject({ amount: 30, ads: { items: [{ id: 'TIKTOK', vat: 0 }] }, invoices: { items: [{ covers: 'META' }] } });
    await withAds.setAdVat(storeId, { provider: 'TIKTOK', vatPercent: null });
    expect((await withAds.read(storeId, {})).adBills[1]!.vatPercent).toBeNull();
  });

  it('keeps what the merchant says about the VAT in product costs', async () => {
    const storeId = await createStore();
    expect((await service.read(storeId)).productCostVat).toEqual({ vatPercent: null, vatOnTop: false });
    await service.setProductCostVat(storeId, { vatPercent: 14, vatOnTop: true });
    expect((await service.read(storeId)).productCostVat).toEqual({ vatPercent: 14, vatOnTop: true });
    // It says what a cost holds, not what was paid: that comes from the invoices of the stock.
    expect((await service.read(storeId)).paid.missing).toEqual(['NOTHING_RECORDED']);
  });

  it('is off where the store is switched off', async () => {
    const storeId = await createStore();
    await prisma.storeFeatureFlag.create({ data: { storeId, key: 'vat-report', enabled: false } });
    await expect(service.read(storeId)).rejects.toMatchObject({ statusCode: 404, code: 'VAT_REPORT_NOT_ENABLED' });
  });
});
