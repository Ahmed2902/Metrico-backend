import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { taxLine } from '../shopify/order/line-tax.cases.js';
import { allocation } from '../shopify/order/line-value.cases.js';
import { DiscountEconomicsRepository, MIN_DISCOUNT_ORDERS } from '../../../src/modules/business-performance/discount-economics.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const at = (iso: string) => new Date(iso);
const FROM = at('2026-11-01T00:00:00Z');
const TO = at('2026-12-01T00:00:00Z');

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.orderLineEconomics.deleteMany({ where: { storeId } });
    await prisma.orderLineItem.deleteMany({ where: { order: { storeId } } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

async function fixture() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Discounts', myshopifyDomain: `dc-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'UTC' } });
  storeIds.push(store.id);
  const product = (title: string) => prisma.product.create({ data: { storeId: store.id, shopifyProductId: `gid://shopify/Product/${randomUUID()}`, title, status: 'ACTIVE' } });
  const sale = async (productId: string, codes: string[], opts: { units?: number; revenueNet?: number | null; cogsNet?: number | null; discount?: number; unitsRefunded?: number; currency?: string; cancelled?: boolean; test?: boolean; iso?: string } = {}) => {
    const iso = opts.iso ?? '2026-11-15T10:00:00Z';
    const units = opts.units ?? 1;
    const o = await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#1', shopifyCreatedAt: at(iso), currencyCode: opts.currency ?? 'EGP', currentTotalAmount: 100, discountCodes: codes, isTest: opts.test ?? false, ...(opts.cancelled ? { cancelledAt: at(iso) } : {}) } });
    const item = await prisma.orderLineItem.create({ data: { orderId: o.id, productId, shopifyLineItemId: `gid://shopify/LineItem/${randomUUID()}`, title: 'x', quantity: units, currentQuantity: units, totalDiscount: opts.discount ?? 0 } });
    await prisma.orderLineEconomics.create({ data: { storeId: store.id, orderId: o.id, orderLineItemId: item.id, productId, orderedAt: at(iso), currency: opts.currency ?? 'EGP', unitsSold: units, unitsRefunded: opts.unitsRefunded ?? 0, unitsReversed: 0, revenueNet: opts.revenueNet === undefined ? 150 : opts.revenueNet, cogsNet: opts.cogsNet === undefined ? 130 : opts.cogsNet } });
  };
  const many = async (n: number, ...args: Parameters<typeof sale>) => { for (let i = 0; i < n; i++) await sale(...args); };
  return { store, product, sale, many };
}
const read = (storeId: string) => new DiscountEconomicsRepository().groups(storeId, 'EGP', FROM, TO);

describeDatabase('DiscountEconomicsRepository (AHM-255)', () => {
  it('groups orders that used one code by code and product, with revenue, cost and the discount given', async () => {
    const { store, product, many } = await fixture();
    const shirt = await product('Linen shirt');
    const scarf = await product('Wool scarf');
    await many(MIN_DISCOUNT_ORDERS, shirt.id, ['WELCOME25'], { units: 2, revenueNet: 300, cogsNet: 260, discount: 100 });
    await many(MIN_DISCOUNT_ORDERS, scarf.id, ['WELCOME25'], { revenueNet: 90, cogsNet: 50, discount: 10 });
    const rows = await read(store.id);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.productName === 'Linen shirt')).toEqual({ code: 'WELCOME25', productId: shirt.id, productName: 'Linen shirt', orders: 10, units: 20, revenue: 3000, cogs: 2600, discount: 1000, knownLines: 10, unknownLines: 0, unreadableLines: 0 });
    expect(rows.find((r) => r.productName === 'Wool scarf')).toMatchObject({ orders: 10, units: 10, revenue: 900, cogs: 500, discount: 100 });
  });

  it('counts only the discount on the units that were kept, and net units', async () => {
    const { store, product, many } = await fixture();
    const shirt = await product('Linen shirt');
    // 4 units sold with 40 off, 1 refunded: 3 kept, so 30 of the discount stays.
    await many(MIN_DISCOUNT_ORDERS, shirt.id, ['A'], { units: 4, unitsRefunded: 1, revenueNet: 300, cogsNet: 200, discount: 40 });
    expect((await read(store.id))[0]).toMatchObject({ units: 30, discount: 300 });
  });

  it('leaves out orders with no code, with two codes, test and cancelled orders, other currencies and other dates', async () => {
    const { store, product, many } = await fixture();
    const shirt = await product('Linen shirt');
    await many(MIN_DISCOUNT_ORDERS, shirt.id, ['A']);
    await many(5, shirt.id, []);
    await many(5, shirt.id, ['A', 'B']);
    await many(5, shirt.id, ['A'], { test: true });
    await many(5, shirt.id, ['A'], { cancelled: true });
    await many(5, shirt.id, ['A'], { currency: 'USD' });
    await many(5, shirt.id, ['A'], { iso: '2026-10-01T10:00:00Z' });
    const rows = await read(store.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ code: 'A', orders: 10 });
  });

  it('does not return a code with fewer orders than the minimum', async () => {
    const { store, product, many } = await fixture();
    await many(MIN_DISCOUNT_ORDERS - 1, (await product('Linen shirt')).id, ['A']);
    expect(await read(store.id)).toEqual([]);
  });

  it('counts lines whose product cost is unknown apart, and keeps them out of the sums', async () => {
    const { store, product, many } = await fixture();
    const shirt = await product('Linen shirt');
    await many(6, shirt.id, ['A'], { revenueNet: 100, cogsNet: 60, discount: 20 });
    await many(6, shirt.id, ['A'], { revenueNet: 100, cogsNet: null, discount: 20 });
    expect((await read(store.id))[0]).toMatchObject({ orders: 12, knownLines: 6, unknownLines: 6, revenue: 600, cogs: 360, discount: 120 });
  });

  it('without the tax in prices: the discount is without tax too, so its share of the price stays 10%', async () => {
    const { store, product, many } = await fixture();
    // 228.00 - 22.80 = 205.20 with 25.20 tax: 180 without, and a discount of 20 on a price of 200.
    await many(MIN_DISCOUNT_ORDERS, (await product('Linen shirt')).id, ['A'], { units: 2, revenueNet: 180, cogsNet: 60 });
    await prisma.storeFeatureFlag.createMany({ data: ['order-discount-net', 'sales-without-tax'].map((key) => ({ storeId: store.id, key, enabled: true })) });
    await prisma.order.updateMany({ where: { storeId: store.id }, data: { taxesIncluded: true } });
    await prisma.orderLineItem.updateMany({ where: { order: { storeId: store.id } }, data: { originalTotal: '228', discountedTotal: '228', discountAllocations: [allocation('22.80')], taxLines: [taxLine('25.20')] } });
    await prisma.orderLineEconomics.updateMany({ where: { storeId: store.id }, data: { discountNet: true, withoutTax: true } });
    expect((await read(store.id))[0]).toMatchObject({ orders: 10, revenue: 1800, discount: expect.closeTo(200, 6) });
    await prisma.storeFeatureFlag.deleteMany({ where: { storeId: store.id } });
  });

  it('leaves a code out while one of its lines waits to be rebuilt, not a part of it', async () => {
    const { store, product, many } = await fixture();
    await many(MIN_DISCOUNT_ORDERS + 1, (await product('Linen shirt')).id, ['A'], { revenueNet: 100, cogsNet: 60 });
    const row = await prisma.orderLineEconomics.findFirstOrThrow({ where: { storeId: store.id } });
    await prisma.orderLineEconomics.update({ where: { id: row.id }, data: { discountNet: true } });
    expect(await read(store.id)).toEqual([]);
    await prisma.orderLineEconomics.update({ where: { id: row.id }, data: { discountNet: false } });
    expect(await read(store.id)).toHaveLength(1);
  });
});
