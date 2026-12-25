import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { BusinessPerformanceRepository } from '../../../src/modules/business-performance/business-performance.repository.js';
import { MoneyService } from '../../../src/modules/business-performance/money.service.js';
import { CustomersMcpToolExecutor } from '../../../src/modules/mcp/tools/customers-mcp-tools.js';
import { CustomersService, customersQuerySchema } from '../../../src/modules/customers/customers.service.js';
import { CostService } from '../../../src/modules/costs/cost.service.js';
import { OperatingCostService } from '../../../src/modules/costs/operating-cost.service.js';
import { PaymentFeeService } from '../../../src/modules/costs/payment-fee.service.js';
import { ReturnsService } from '../../../src/modules/costs/returns.service.js';
import { ShippingCostService } from '../../../src/modules/costs/shipping.service.js';
import { ShopifyOrderRepository } from '../../../src/modules/shopify/order/shopify-order.repository.js';
import type { ShopifyImportedOrder } from '../../../src/modules/shopify/order/shopify-order.types.js';
import { customerProofHash } from '../../../src/modules/tracking-core/index.js';
import { ShopifyPrivacyRedactionRepository } from '../../../src/modules/shopify/privacy/shopify-privacy-redaction.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const d = (iso: string) => new Date(`${iso}T12:00:00.000Z`);
const NOW = d('2026-03-20');

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({
    data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Customers', myshopifyDomain: `cust-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' },
  });
  storeIds.push(store.id);
  const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${unique}`, title: 'Tee', status: 'ACTIVE' } });
  const variant = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `v-${unique}`, title: 'A' } });
  await prisma.variantCost.create({ data: { variantId: variant.id, amount: 50, currency: 'EGP', source: 'SHOPIFY', effectiveFrom: d('2026-01-01') } });

  const orderIds: Record<string, { id: string; shopifyOrderId: string }> = {};
  const mk = async (name: string, date: string, customerKey: string | null, index: number | null, price: number, source: string | null) => {
    const shopifyOrderId = `gid://shopify/Order/${randomUUID()}`;
    const o = await prisma.order.create({
      data: {
        storeId: store.id,
        shopifyOrderId,
        name,
        shopifyCreatedAt: d(date),
        currencyCode: 'EGP',
        currentTotalAmount: price,
        currentShippingAmount: 0,
        displayFulfillmentStatus: 'FULFILLED',
        customerKey,
        customerOrderIndex: index,
        ...(source ? { journeyTouches: [{ utmSource: source }] } : {}),
        lineItems: { create: { shopifyLineItemId: randomUUID(), productId: product.id, variantId: variant.id, title: 'Tee', quantity: 1, currentQuantity: 1, originalTotal: price, discountedTotal: price } },
      },
    });
    orderIds[name] = { id: o.id, shopifyOrderId };
  };
  // Customer A: first order 1 March, a repeat on 12 March. Customer B: one order. One guest. One order with no index.
  await mk('#1', '2026-03-01', 'key-a', 1, 200, 'meta');
  await mk('#2', '2026-03-12', 'key-a', 2, 300, null);
  await mk('#3', '2026-03-05', 'key-b', 1, 100, 'google');
  await mk('#4', '2026-03-08', null, 1, 100, null);
  await mk('#5', '2026-03-09', 'key-c', null, 100, null);
  await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#6', shopifyCreatedAt: d('2026-03-10'), currencyCode: 'EGP', cancelledAt: d('2026-03-10'), currentTotalAmount: 999, customerKey: 'key-z', customerOrderIndex: 1 } });
  return { storeId: store.id, orderIds };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.shopifyOrderRedaction.deleteMany({ where: { storeId } });
    await prisma.orderLineItem.deleteMany({ where: { order: { storeId } } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.variantCost.deleteMany({ where: { variant: { storeId } } });
    await prisma.productVariant.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.webhookDelivery.deleteMany({ where: { payload: { path: ['storeId'], equals: storeId } } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

function service(courier = false) {
  const costs = new CostService(undefined, () => NOW);
  const shipping = new ShippingCostService(undefined, () => NOW);
  if (courier) shipping.rangeRows = (async (...args: Parameters<ShippingCostService['rangeRows']>) => ({ ...(await ShippingCostService.prototype.rangeRows.apply(shipping, args)), courierConnected: true })) as ShippingCostService['rangeRows'];
  const money = new MoneyService(
    new BusinessPerformanceRepository(),
    new ReturnsService(undefined, costs, () => NOW),
    shipping,
    new PaymentFeeService(undefined, () => NOW),
    new OperatingCostService(undefined, () => NOW),
    { dailySpend: async () => ({ channels: [], connectedProviders: [], accountCount: 0, days: [], blocked: null }) } as never,
    () => NOW,
  );
  return new CustomersService(undefined, money, () => NOW);
}
const query = (extra: Record<string, string> = {}) => customersQuerySchema.parse({ from: '2026-03-01', to: '2026-03-20', ...extra });

describeDatabase('Customers with a real database (AHM-187)', () => {
  it('splits new and returning orders and shows Unknown where Shopify gave no count', async () => {
    const s = await setup();
    const res = await service().read(s.storeId, query({ compare: 'false' }));
    expect(res.period).toMatchObject({ orders: 5, guestOrders: 1, newOrders: 3, returningOrders: 1, unknownOrders: 1 });
    expect(res.identity).toMatchObject({ state: 'PARTIAL', orders: 5, ordersWithCustomer: 4, guestOrders: 1 });
    // The cancelled order is never counted.
    expect(res.dataQuality.map((q) => q.code)).toEqual(expect.arrayContaining(['CUSTOMER_ID_PARTIAL', 'ORDERS_CANCELLED_EXCLUDED']));
    expect(res.previous).toBeNull();
  });

  it('flags customer identity as not captured when no order carries a key', async () => {
    const s = await setup();
    await prisma.order.updateMany({ where: { storeId: s.storeId }, data: { customerKey: null } });
    const res = await service().read(s.storeId, query());
    expect(res.identity.state).toBe('NOT_CAPTURED');
    expect(res.dataQuality.map((q) => q.code)).toContain('CUSTOMER_ID_NOT_CAPTURED');
  });

  it('never returns a customer key, name, email or phone', async () => {
    const s = await setup();
    const text = JSON.stringify(await service().read(s.storeId, query()));
    expect(text).not.toMatch(/key-[abcz]/);
    expect(text).not.toMatch(/customerKey/);
    expect(text).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
    // Product ids (UUIDs) are legitimate group keys and a random one can hold nine digits in a row, so look for phone-like numbers outside them.
    expect(text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '')).not.toMatch(/\+?\d{9,}/);
  });

  it('drops a customer from every aggregate after a Shopify customers/redact', async () => {
    const s = await setup();
    const before = await service().read(s.storeId, query());
    expect(before.identity.ordersWithCustomer).toBe(4);
    const delivery = await prisma.webhookDelivery.create({ data: { provider: 'SHOPIFY', externalDeliveryId: `d-${randomUUID()}`, topic: 'customers/redact', payload: { storeId: s.storeId } } });
    await new ShopifyPrivacyRedactionRepository().redactCustomerOrders(s.storeId, delivery.id, [s.orderIds['#1']!.shopifyOrderId, s.orderIds['#2']!.shopifyOrderId]);
    const after = await service().read(s.storeId, query());
    expect(after.identity).toMatchObject({ orders: 3, ordersWithCustomer: 2, guestOrders: 1 });
    expect(after.period).toMatchObject({ orders: 3, returningOrders: 0, newOrders: 2, unknownOrders: 1 });
  });

  it('keeps the numbers the same in both courier modes and says which mode it is in', async () => {
    const s = await setup();
    const off = await service(false).read(s.storeId, query());
    const on = await service(true).read(s.storeId, query());
    expect(off.courier).toMatchObject({ connected: false, mode: 'NO_COURIER' });
    expect(on.courier).toMatchObject({ connected: true, mode: 'COURIER_CONNECTED_OUTCOMES_PENDING' });
    expect(on.period).toEqual(off.period);
  });

  it('rejects an inverted range', async () => {
    const s = await setup();
    await expect(service().read(s.storeId, query({ from: '2026-03-10', to: '2026-03-01' }))).rejects.toMatchObject({ code: 'CUSTOMERS_BAD_RANGE' });
  });

  it('stores a store-scoped hash of the customer id, leaves it alone when a sync did not ask, and keeps the id out of raw JSON', async () => {
    const s = await setup();
    const bag = { shopMoney: { amount: '100', currencyCode: 'EGP' }, presentmentMoney: { amount: '100', currencyCode: 'EGP' } };
    const imported = (customer: { id: string } | null | undefined): ShopifyImportedOrder =>
      ({
        id: 'gid://shopify/Order/9001', name: '#9001', createdAt: '2026-03-02T10:00:00.000Z', updatedAt: '2026-03-02T10:00:00.000Z', test: false, currencyCode: 'EGP',
        currentSubtotalPriceSet: bag, currentShippingPriceSet: bag, currentTotalDiscountsSet: bag, currentTotalTaxSet: bag, currentTotalPriceSet: bag,
        discountCodes: [], refunds: [], lineItems: [],
        ...(customer !== undefined ? { customer } : {}),
      }) as ShopifyImportedOrder;
    const repo = new ShopifyOrderRepository();
    const saved = await repo.upsertOrderWithLineItems(s.storeId, imported({ id: 'gid://shopify/Customer/77' }));
    const row = await prisma.order.findUniqueOrThrow({ where: { id: saved!.id } });
    expect(row.customerKey).toBe(customerProofHash(s.storeId, 'gid://shopify/Customer/77'));
    expect(JSON.stringify(row.rawJson)).not.toContain('Customer/77');
    // A sync without the field (the flag is off) keeps the key.
    await repo.upsertOrderWithLineItems(s.storeId, imported(undefined));
    expect((await prisma.order.findUniqueOrThrow({ where: { id: saved!.id } })).customerKey).toBe(row.customerKey);
    // A guest order is recorded as no customer.
    await repo.upsertOrderWithLineItems(s.storeId, imported(null));
    expect((await prisma.order.findUniqueOrThrow({ where: { id: saved!.id } })).customerKey).toBeNull();
  });

  it('returns identical numbers through the REST read and the MCP tool', async () => {
    const s = await setup();
    const svc = service();
    const rest = await svc.read(s.storeId, query());
    const mcp = new CustomersMcpToolExecutor(svc);
    const overview = (await mcp.call(s.storeId, 'metrico_get_customers', { from: '2026-03-01', to: '2026-03-20' })) as any;
    expect(overview.period).toEqual(rest.period);
    expect(overview.previous).toEqual(rest.previous);
    expect(overview.identity).toEqual(rest.identity);
    expect(((await mcp.call(s.storeId, 'metrico_get_customers', { from: '2026-03-01', to: '2026-03-20', view: 'cohorts' })) as any).cohorts).toEqual(rest.cohorts);
    expect(((await mcp.call(s.storeId, 'metrico_get_customers', { from: '2026-03-01', to: '2026-03-20', view: 'breakdown', breakdown: 'channel' })) as any).groups).toEqual(rest.breakdowns.channel);
  });
});
