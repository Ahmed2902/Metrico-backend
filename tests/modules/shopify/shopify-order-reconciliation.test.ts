import { afterEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../../src/config/env.js';
import { AppError } from '../../../src/errors/app-error.js';
import type { ShopifyBulkService } from '../../../src/modules/shopify/bulk/shopify-bulk.service.js';
import type { ShopifyOrderRepository } from '../../../src/modules/shopify/order/shopify-order.repository.js';
import { ShopifyOrderService } from '../../../src/modules/shopify/order/shopify-order.service.js';
import type { ShopifyApiService } from '../../../src/modules/shopify/shared/shopify-api.service.js';

const context = {
  storeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  shop: 'example-store.myshopify.com',
  accessToken: 'access-token',
  connectionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  apiVersion: '2026-07',
};

function money(amount: string) {
  return {
    shopMoney: { amount, currencyCode: 'USD' },
    presentmentMoney: { amount, currencyCode: 'USD' },
  };
}

function lineItem(id: string) {
  return {
    id,
    sku: 'SKU-1',
    title: 'Product',
    variantTitle: 'Default',
    quantity: 1,
    currentQuantity: 1,
    refundableQuantity: 1,
    requiresShipping: true,
    restockable: true,
    product: { id: 'gid://shopify/Product/1' },
    variant: { id: 'gid://shopify/ProductVariant/1' },
    originalUnitPriceSet: money('10.00'),
    originalTotalSet: money('10.00'),
    discountedTotalSet: money('10.00'),
    discountedUnitPriceAfterAllDiscountsSet: money('10.00'),
    totalDiscountSet: money('0.00'),
    discountAllocations: [],
  };
}

function orderPage(options?: {
  nodes?: ReturnType<typeof lineItem>[];
  hasNextPage?: boolean;
  cursor?: string | null;
  refunds?: unknown[];
}) {
  return {
    order: {
      id: 'gid://shopify/Order/1',
      name: '#1001',
      createdAt: '2026-08-01T10:00:00.000Z',
      processedAt: '2026-08-01T10:01:00.000Z',
      updatedAt: '2026-08-20T10:00:00.000Z',
      cancelledAt: null,
      cancelReason: null,
      sourceName: 'web',
      test: false,
      currencyCode: 'USD',
      presentmentCurrencyCode: 'USD',
      displayFinancialStatus: 'PAID',
      displayFulfillmentStatus: 'FULFILLED',
      currentSubtotalLineItemsQuantity: 2,
      currentSubtotalPriceSet: money('20.00'),
      currentShippingPriceSet: money('0.00'),
      currentTotalDiscountsSet: money('0.00'),
      currentTotalTaxSet: money('0.00'),
      currentTotalPriceSet: money('20.00'),
      discountCodes: [],
      refunds: options?.refunds ?? [],
      lineItems: {
        nodes: options?.nodes ?? [lineItem('gid://shopify/LineItem/1')],
        pageInfo: {
          hasNextPage: options?.hasNextPage ?? false,
          endCursor: options?.cursor ?? null,
        },
      },
    },
  };
}

function refundResponse() {
  return {
    refund: {
      id: 'gid://shopify/Refund/1',
      createdAt: '2026-08-20T10:00:00.000Z',
      processedAt: '2026-08-20T10:00:00.000Z',
      updatedAt: '2026-08-20T10:00:00.000Z',
      totalRefundedSet: money('10.00'),
      refundLineItems: {
        nodes: [
          {
            id: 'gid://shopify/RefundLineItem/1',
            quantity: 1,
            restocked: true,
            restockType: 'RETURN',
            lineItem: { id: 'gid://shopify/LineItem/1' },
            location: null,
            priceSet: money('10.00'),
            subtotalSet: money('10.00'),
            totalTaxSet: money('0.00'),
          },
        ],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    },
  };
}

function refundTransactionsResponse() {
  return {
    refund: {
      id: 'gid://shopify/Refund/1',
      transactions: {
        nodes: [
          {
            id: 'gid://shopify/OrderTransaction/1',
            kind: 'REFUND',
            status: 'SUCCESS',
            gateway: 'cash_on_delivery',
            createdAt: '2026-08-20T10:00:00.000Z',
            processedAt: null,
            parentTransaction: null,
            amountSet: money('10.00'),
          },
        ],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    },
  };
}

function buildService(responses: unknown[]) {
  const repository = {
    upsertOrderWithLineItems: vi.fn().mockResolvedValue({
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      lineItems: [
        {
          id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          shopifyLineItemId: 'gid://shopify/LineItem/1',
        },
        {
          id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          shopifyLineItemId: 'gid://shopify/LineItem/2',
        },
      ],
    }),
    upsertRefundWithLineItems: vi.fn().mockResolvedValue(true),
  } as unknown as ShopifyOrderRepository;
  const requestAdminGraphql = vi.fn();
  for (const response of responses) requestAdminGraphql.mockResolvedValueOnce(response);

  return {
    repository,
    requestAdminGraphql,
    service: new ShopifyOrderService(
      repository,
      { requestAdminGraphql } as unknown as ShopifyApiService,
      {} as ShopifyBulkService,
    ),
  };
}

describe('ShopifyOrderService current-order reconciliation', () => {
  it('imports test orders when Shopify denies optional purchasingEntity access', async () => {
    const page = orderPage();
    page.order.test = true;
    const { service, repository, requestAdminGraphql } = buildService([]);
    requestAdminGraphql
      .mockRejectedValueOnce(
        new AppError(
          'Shopify GraphQL request failed: Access denied for purchasingEntity field.',
          502,
          'SHOPIFY_GRAPHQL_FAILED',
        ),
      )
      .mockResolvedValueOnce(page);
    await expect(service.reconcileOrder(context, page.order.id)).resolves.toMatchObject({
      found: true,
    });
    expect(requestAdminGraphql.mock.calls[0]![0].query).toContain('purchasingEntity');
    expect(requestAdminGraphql.mock.calls[1]![0].query).not.toContain('purchasingEntity');
    expect(requestAdminGraphql.mock.calls[1]![0].query).toContain('firstVisit');
    expect(repository.upsertOrderWithLineItems).toHaveBeenCalledWith(
      context.storeId,
      expect.objectContaining({ test: true }),
    );
  });

  it('passes the payment gateway names on, and still imports the order when Shopify rejects the field', async () => {
    const page = orderPage();
    const withGateways = { order: { ...page.order, paymentGatewayNames: ['Cash on Delivery (COD)'] } };
    const { service, repository, requestAdminGraphql } = buildService([withGateways]);
    await service.reconcileOrder(context, page.order.id);
    expect(requestAdminGraphql.mock.calls[0]![0].query).toContain('paymentGatewayNames');
    expect(repository.upsertOrderWithLineItems).toHaveBeenLastCalledWith(context.storeId, expect.objectContaining({ paymentGatewayNames: ['Cash on Delivery (COD)'] }));

    requestAdminGraphql
      .mockRejectedValueOnce(new AppError("Shopify GraphQL request failed: Field 'paymentGatewayNames' doesn't exist on type 'Order'", 502, 'SHOPIFY_GRAPHQL_FAILED'))
      .mockResolvedValueOnce(page);
    await expect(service.reconcileOrder(context, page.order.id)).resolves.toMatchObject({ found: true });
    const retried = requestAdminGraphql.mock.calls[2]![0].query;
    expect(retried).not.toContain('paymentGatewayNames');
    expect(retried).toContain('purchasingEntity');
    // Left out, not empty: an empty list would erase gateways stored earlier.
    expect(vi.mocked(repository.upsertOrderWithLineItems).mock.lastCall![1]).not.toHaveProperty('paymentGatewayNames');
  });

  describe('when Shopify denies several optional fields', () => {
    const original = { customer: env.SHOPIFY_ORDER_CUSTOMER_SYNC, region: env.SHOPIFY_ORDER_REGION_SYNC };
    afterEach(() => {
      env.SHOPIFY_ORDER_CUSTOMER_SYNC = original.customer;
      env.SHOPIFY_ORDER_REGION_SYNC = original.region;
    });
    const failed = (message: string) => new AppError(`Shopify GraphQL request failed: ${message}`, 502, 'SHOPIFY_GRAPHQL_FAILED');
    const build = () => {
      env.SHOPIFY_ORDER_CUSTOMER_SYNC = true;
      env.SHOPIFY_ORDER_REGION_SYNC = true;
      return buildService([]);
    };
    const sent = (mock: ReturnType<typeof vi.fn>, call: number) => (mock.mock.calls[call]![0] as { query: string }).query;

    it('removes every field one message names, and keeps the visits', async () => {
      const { service, requestAdminGraphql } = build();
      requestAdminGraphql
        .mockRejectedValueOnce(failed("Field 'paymentGatewayNames' doesn't exist on type 'Order'; Access denied for customer field.; Access denied for purchasingEntity field."))
        .mockResolvedValueOnce(orderPage());
      await expect(service.reconcileOrder(context, 'gid://shopify/Order/1')).resolves.toMatchObject({ found: true });
      for (const field of ['paymentGatewayNames', 'customer { id }', 'purchasingEntity']) expect(sent(requestAdminGraphql, 1)).not.toContain(field);
      expect(sent(requestAdminGraphql, 1)).toContain('shippingAddress');
      expect(sent(requestAdminGraphql, 1)).toContain('firstVisit');
    });

    it('imports the order after all five optional parts are denied one after another, on every page', async () => {
      const { service, requestAdminGraphql, repository } = build();
      for (const field of ['paymentGatewayNames', 'customer', 'shippingAddress', 'purchasingEntity', 'firstVisit']) requestAdminGraphql.mockRejectedValueOnce(failed(`Access denied for ${field} field.`));
      requestAdminGraphql
        .mockResolvedValueOnce(orderPage({ hasNextPage: true, cursor: 'c1' }))
        .mockResolvedValueOnce(orderPage({ nodes: [lineItem('gid://shopify/LineItem/2')] }));
      await expect(service.reconcileOrder(context, 'gid://shopify/Order/1')).resolves.toMatchObject({ found: true });
      // Five denials, then one request per page: the second page does not ask for the denied fields again.
      expect(requestAdminGraphql).toHaveBeenCalledTimes(7);
      for (const field of ['paymentGatewayNames', 'customer { id }', 'shippingAddress', 'purchasingEntity', 'firstVisit', 'lastVisit']) expect(sent(requestAdminGraphql, 6)).not.toContain(field);
      expect(repository.upsertOrderWithLineItems).toHaveBeenCalledTimes(1);
    });

    it('drops the visits once for an error that names no field, then gives up', async () => {
      const { service, requestAdminGraphql } = build();
      requestAdminGraphql.mockRejectedValue(failed('Something else'));
      await expect(service.reconcileOrder(context, 'gid://shopify/Order/1')).rejects.toMatchObject({ code: 'SHOPIFY_GRAPHQL_FAILED' });
      expect(requestAdminGraphql).toHaveBeenCalledTimes(2);
      expect(sent(requestAdminGraphql, 1)).not.toContain('firstVisit');
      expect(sent(requestAdminGraphql, 1)).toContain('paymentGatewayNames');
    });

    it('does not retry an error of another kind', async () => {
      const { service, requestAdminGraphql } = build();
      requestAdminGraphql.mockRejectedValue(new AppError('Shopify rate limit was exceeded', 503, 'SHOPIFY_THROTTLED'));
      await expect(service.reconcileOrder(context, 'gid://shopify/Order/1')).rejects.toMatchObject({ code: 'SHOPIFY_THROTTLED' });
      expect(requestAdminGraphql).toHaveBeenCalledTimes(1);
    });
  });

  it('paginates only the line items of the single changed order and persists one complete order', async () => {
    const first = orderPage({
      nodes: [lineItem('gid://shopify/LineItem/1')],
      hasNextPage: true,
      cursor: 'line-cursor-1',
    });
    const second = orderPage({
      nodes: [lineItem('gid://shopify/LineItem/2')],
      hasNextPage: false,
    });
    const { repository, requestAdminGraphql, service } = buildService([first, second]);

    const result = await service.reconcileOrder(context, 'gid://shopify/Order/1');

    expect(result).toMatchObject({ found: true });
    expect(requestAdminGraphql).toHaveBeenCalledTimes(2);
    expect(requestAdminGraphql.mock.calls[1]?.[0].variables).toMatchObject({
      after: 'line-cursor-1',
    });
    expect(repository.upsertOrderWithLineItems).toHaveBeenCalledWith(
      context.storeId,
      expect.objectContaining({
        id: 'gid://shopify/Order/1',
        lineItems: [
          expect.objectContaining({ id: 'gid://shopify/LineItem/1' }),
          expect.objectContaining({ id: 'gid://shopify/LineItem/2' }),
        ],
      }),
    );
  });

  it('hydrates and persists refunds while reconciling the changed order', async () => {
    const refundHeader = {
      id: 'gid://shopify/Refund/1',
      createdAt: '2026-08-20T10:00:00.000Z',
      processedAt: '2026-08-20T10:00:00.000Z',
      updatedAt: '2026-08-20T10:00:00.000Z',
      totalRefundedSet: money('10.00'),
    };
    const { repository, service } = buildService([
      orderPage({ refunds: [refundHeader] }),
      refundResponse(),
      refundTransactionsResponse(),
    ]);

    const result = await service.reconcileOrder(context, 'gid://shopify/Order/1');

    expect(result).toMatchObject({
      found: true,
      result: {
        breakdown: { orders: 1, lineItems: 1, refunds: 1, refundLineItems: 1 },
      },
    });
    expect(repository.upsertRefundWithLineItems).toHaveBeenCalledTimes(1);
  });

  it('returns not found without writing when the order was deleted before processing', async () => {
    const { repository, service } = buildService([{ order: null }]);

    await expect(service.reconcileOrder(context, 'gid://shopify/Order/1')).resolves.toEqual({
      found: false,
    });
    expect(repository.upsertOrderWithLineItems).not.toHaveBeenCalled();
  });
});
