import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { prisma } from '../../../src/lib/prisma.js';
import { ShopifyOrderRepository } from '../../../src/modules/shopify/order/shopify-order.repository.js';
import { ShopifyOrderService } from '../../../src/modules/shopify/order/shopify-order.service.js';
import type { ShopifyRefund } from '../../../src/modules/shopify/order/shopify-order.schema.js';
import type { ShopifyImportedOrder } from '../../../src/modules/shopify/order/shopify-order.types.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const createdStoreIds: string[] = [];

function money(amount: string) {
  return {
    shopMoney: { amount, currencyCode: 'USD' },
    presentmentMoney: { amount, currencyCode: 'USD' },
  };
}

function orderFixture(): ShopifyImportedOrder {
  return {
    id: 'gid://shopify/Order/9001',
    name: '#9001',
    createdAt: '2026-08-01T10:00:00.000Z',
    processedAt: '2026-08-01T10:01:00.000Z',
    updatedAt: '2026-08-02T10:00:00.000Z',
    cancelledAt: null,
    cancelReason: null,
    sourceName: 'web',
    test: false,
    currencyCode: 'USD',
    presentmentCurrencyCode: 'USD',
    displayFinancialStatus: 'PARTIALLY_REFUNDED',
    displayFulfillmentStatus: 'FULFILLED',
    currentSubtotalLineItemsQuantity: 1,
    currentSubtotalPriceSet: money('45.00'),
    currentShippingPriceSet: money('5.00'),
    currentTotalDiscountsSet: money('10.00'),
    currentTotalTaxSet: money('4.50'),
    currentTotalPriceSet: money('54.50'),
    discountCodes: ['WELCOME10'],
    refunds: [
      {
        id: 'gid://shopify/Refund/9001',
        createdAt: null,
        processedAt: '2026-08-02T10:01:00.000Z',
        updatedAt: '2026-08-02T10:02:00.000Z',
        totalRefundedSet: money('49.50'),
      },
    ],
    lineItems: [
      {
        id: 'gid://shopify/LineItem/9001',
        sku: 'HOODIE-BLK-L',
        title: 'Black Hoodie',
        variantTitle: 'Large',
        quantity: 2,
        currentQuantity: 1,
        refundableQuantity: 1,
        requiresShipping: true,
        restockable: true,
        product: null,
        variant: null,
        originalUnitPriceSet: money('50.00'),
        originalTotalSet: money('100.00'),
        discountedTotalSet: money('90.00'),
        discountedUnitPriceAfterAllDiscountsSet: money('45.00'),
        totalDiscountSet: money('10.00'),
        discountAllocations: [{ allocatedAmountSet: money('10.00') }],
      },
    ],
  };
}

function refundFixture(): ShopifyRefund {
  return {
    id: 'gid://shopify/Refund/9001',
    createdAt: null,
    processedAt: '2026-08-02T10:01:00.000Z',
    updatedAt: '2026-08-02T10:02:00.000Z',
    totalRefundedSet: money('49.50'),
    refundLineItems: {
      nodes: [
        {
          id: null,
          quantity: 1,
          restocked: true,
          restockType: 'RETURN',
          lineItem: { id: 'gid://shopify/LineItem/9001' },
          location: null,
          priceSet: money('50.00'),
          subtotalSet: money('45.00'),
          totalTaxSet: money('4.50'),
        },
      ],
      pageInfo: { hasNextPage: false, endCursor: null },
    },
    transactions: [
      {
        id: 'gid://shopify/OrderTransaction/9001',
        kind: 'REFUND',
        status: 'SUCCESS',
        gateway: 'cash_on_delivery',
        amountSet: money('49.50'),
        parentTransaction: { id: 'gid://shopify/OrderTransaction/9000' },
        createdAt: '2026-08-02T10:00:00.000Z',
        processedAt: '2026-08-02T10:01:00.000Z',
      },
      {
        id: 'gid://shopify/OrderTransaction/9002',
        kind: 'REFUND',
        status: 'PENDING',
        gateway: null,
        amountSet: money('10.00'),
        createdAt: null,
        processedAt: null,
      },
    ],
  };
}

async function createStore(label: string) {
  const unique = randomUUID();
  const store = await prisma.store.create({
    data: {
      shopifyShopId: `gid://shopify/Shop/${unique}`,
      name: `${label} Store`,
      myshopifyDomain: `${label.toLowerCase()}-${unique}.myshopify.com`,
      currencyCode: 'USD',
      ianaTimezone: 'UTC',
    },
    select: { id: true },
  });
  createdStoreIds.push(store.id);
  return store;
}

afterEach(async () => {
  for (const storeId of createdStoreIds.splice(0)) {
    const orders = await prisma.order.findMany({ where: { storeId }, select: { id: true } });
    const orderIds = orders.map((order) => order.id);
    if (orderIds.length > 0) {
      const refunds = await prisma.refund.findMany({
        where: { orderId: { in: orderIds } },
        select: { id: true },
      });
      const refundIds = refunds.map((refund) => refund.id);
      if (refundIds.length > 0) {
        await prisma.refundLineItem.deleteMany({ where: { refundId: { in: refundIds } } });
        await prisma.refund.deleteMany({ where: { id: { in: refundIds } } });
      }
      await prisma.orderLineItem.deleteMany({ where: { orderId: { in: orderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
    }
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('ShopifyOrderRepository', () => {
  it('stores the payment gateways Shopify names, follows a change, and leaves them alone when the field is missing', async () => {
    const store = await createStore('Gateways');
    const repository = new ShopifyOrderRepository();
    const save = (paymentGatewayNames?: string[] | null) => repository.upsertOrderWithLineItems(store.id, { ...orderFixture(), refunds: [], ...(paymentGatewayNames !== undefined ? { paymentGatewayNames } : {}) });
    const stored = async () => (await prisma.orderPaymentGateway.findMany({ where: { storeId: store.id }, orderBy: { gatewayKey: 'asc' } })).map((g) => [g.gatewayKey, g.gatewayName, g.amount]);

    await save();
    expect(await stored()).toEqual([]);
    // Two gateways: how much each took is unknown, never split.
    await save(['Shopify Payments', 'Gift Card', 'gift_card']);
    expect(await stored()).toEqual([['gift_card', 'gift_card', null], ['shopify_payments', 'Shopify Payments', null]]);
    const before = await prisma.orderPaymentGateway.findMany({ where: { storeId: store.id }, orderBy: { id: 'asc' } });
    await save(['Shopify Payments', 'Gift Card']);
    expect(await prisma.orderPaymentGateway.findMany({ where: { storeId: store.id }, orderBy: { id: 'asc' } })).toEqual(before);
    await save();
    await save(null);
    expect(await stored()).toHaveLength(2);
    await save(['الدفع عند الاستلام']);
    expect(await stored()).toEqual([['الدفع_عند_الاستلام', 'الدفع عند الاستلام', null]]);
    await save([]);
    expect(await stored()).toEqual([]);
  });

  it('a history re-import saves the gateways of an order that was stored without them', async () => {
    const store = await createStore('GatewayReimport');
    const repository = new ShopifyOrderRepository();
    await repository.upsertOrderWithLineItems(store.id, { ...orderFixture(), refunds: [] });
    const before = await prisma.order.findFirstOrThrow({ where: { storeId: store.id }, include: { lineItems: true, paymentGateways: true } });
    expect(before.paymentGateways).toEqual([]);

    // The same order again, as the full history import reads it from Shopify's file.
    const { lineItems, ...header } = orderFixture();
    const bulk = {
      getStatus: async () => ({ id: 'gid://shopify/BulkOperation/1', status: 'COMPLETED', errorCode: null, objectCount: '2', url: 'https://storage.example/orders.jsonl', partialDataUrl: null }),
      streamJsonl: async function* () {
        yield { ...header, refunds: [], paymentGatewayNames: ['Cash on Delivery (COD)'] };
        for (const line of lineItems) yield { ...line, __parentId: header.id };
      },
    };
    const service = new ShopifyOrderService(repository, undefined, bulk as never);
    const context = { storeId: store.id, shop: 'example-store.myshopify.com', accessToken: 'test-token', connectionId: randomUUID(), apiVersion: '2026-07', syncRunId: randomUUID() };
    expect(await service.inspectBulkBackfill(context, 'gid://shopify/BulkOperation/1')).toMatchObject({ state: 'COMPLETED', breakdown: { orders: 1 } });

    const after = await prisma.order.findMany({ where: { storeId: store.id }, include: { lineItems: true, paymentGateways: true } });
    expect(after.map((o) => [o.id, o.lineItems.length, o.paymentGateways.map((g) => g.gatewayKey)])).toEqual([[before.id, before.lineItems.length, ['cash_on_delivery_cod']]]);
  });

  it('keeps only the new gateway when a cash-on-delivery order is later paid another way', async () => {
    const store = await createStore('GatewayChange');
    const repository = new ShopifyOrderRepository();
    const save = (paymentGatewayNames: string[]) => repository.upsertOrderWithLineItems(store.id, { ...orderFixture(), refunds: [], paymentGatewayNames });
    const stored = async () => (await prisma.orderPaymentGateway.findMany({ where: { storeId: store.id } })).map((g) => [g.gatewayKey, g.gatewayName]);

    await save(['Cash on Delivery (COD)']);
    expect(await stored()).toEqual([['cash_on_delivery_cod', 'Cash on Delivery (COD)']]);
    await save(['Paymob']);
    expect(await stored()).toEqual([['paymob', 'Paymob']]);
    expect(await prisma.order.count({ where: { storeId: store.id } })).toBe(1);
  });

  it('persists order/refund history idempotently with nullable refund IDs and source metadata', async () => {
    const store = await createStore('order-repository');
    const repository = new ShopifyOrderRepository();
    const order = orderFixture();
    const refund = refundFixture();

    const first = await repository.upsertOrderWithLineItems(store.id, order);
    expect(first).not.toBeNull();
    expect(await repository.upsertRefundWithLineItems(store.id, first!, refund)).toBe(true);

    const second = await repository.upsertOrderWithLineItems(store.id, order);
    expect(second).not.toBeNull();
    expect(await repository.upsertRefundWithLineItems(store.id, second!, refund)).toBe(true);

    const persisted = await prisma.order.findUniqueOrThrow({
      where: {
        storeId_shopifyOrderId: {
          storeId: store.id,
          shopifyOrderId: order.id,
        },
      },
      include: {
        lineItems: true,
        refunds: { include: { lineItems: true } },
      },
    });

    expect(persisted.sourceName).toBe('web');
    expect(persisted.isTest).toBe(false);
    expect(persisted.lineItems).toHaveLength(1);
    expect(persisted.refunds).toHaveLength(1);
    expect(persisted.refunds[0]?.shopifyCreatedAt).toBeNull();
    expect(persisted.refunds[0]?.lineItems).toHaveLength(1);
    expect(persisted.refunds[0]?.lineItems[0]?.shopifyRefundLineId).toBeNull();

    const transactions = await prisma.refundTransaction.findMany({
      where: { refundId: persisted.refunds[0]!.id },
      orderBy: { shopifyTransactionId: 'asc' },
    });
    expect(transactions.map((t) => [t.shopifyTransactionId, t.status])).toEqual([
      ['gid://shopify/OrderTransaction/9001', 'SUCCESS'],
      ['gid://shopify/OrderTransaction/9002', 'PENDING'],
    ]);
    expect(transactions[0]?.parentShopifyTransactionId).toBe('gid://shopify/OrderTransaction/9000');
    expect(transactions[0]?.amount?.toString()).toBe('49.5');
  });

  it('keeps a refund with no successful transaction distinguishable and replays without duplicates', async () => {
    const store = await createStore('order-refund-transactions');
    const repository = new ShopifyOrderRepository();
    const order = orderFixture();
    const refund = { ...refundFixture(), transactions: [refundFixture().transactions![1]!] };

    const persistedOrder = await repository.upsertOrderWithLineItems(store.id, order);
    await repository.upsertRefundWithLineItems(store.id, persistedOrder!, refund);
    await repository.upsertRefundWithLineItems(store.id, persistedOrder!, refund);
    // The same transaction later succeeds: the current row is updated, not duplicated.
    const succeeded = {
      ...refund,
      transactions: [{ ...refund.transactions![0]!, status: 'SUCCESS' }],
    };
    await repository.upsertRefundWithLineItems(store.id, persistedOrder!, succeeded);

    const rows = await prisma.refundTransaction.findMany({
      where: { refund: { orderId: persistedOrder!.id } },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('SUCCESS');
  });

  it('refuses to recreate an order after a Shopify privacy redaction tombstone exists', async () => {
    const store = await createStore('order-redaction');
    const repository = new ShopifyOrderRepository();
    const order = orderFixture();

    await prisma.shopifyOrderRedaction.create({
      data: {
        storeId: store.id,
        shopifyOrderId: order.id,
      },
    });

    expect(await repository.upsertOrderWithLineItems(store.id, order)).toBeNull();
    expect(
      await prisma.order.findUnique({
        where: {
          storeId_shopifyOrderId: {
            storeId: store.id,
            shopifyOrderId: order.id,
          },
        },
      }),
    ).toBeNull();
  });
});
