import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../../src/errors/app-error.js';
import type { ShopifyBulkService } from '../../../src/modules/shopify/bulk/shopify-bulk.service.js';
import type { ShopifyOrderRepository } from '../../../src/modules/shopify/order/shopify-order.repository.js';
import { env } from '../../../src/config/env.js';
import { queryWithoutDeniedFields } from '../../../src/modules/shopify/order/shopify-order.optional-fields.js';
import { ShopifyOrderService } from '../../../src/modules/shopify/order/shopify-order.service.js';
import type { ShopifyApiService } from '../../../src/modules/shopify/shared/shopify-api.service.js';

const syncContext = {
  storeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  shop: 'example-store.myshopify.com',
  accessToken: 'shopify-access-token',
  connectionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  apiVersion: '2026-07',
  syncRunId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
};

function money(amount: string) {
  return {
    shopMoney: { amount, currencyCode: 'USD' },
    presentmentMoney: { amount, currencyCode: 'USD' },
  };
}

function orderLine() {
  return {
    id: 'gid://shopify/Order/1',
    name: '#1001',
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
        id: 'gid://shopify/Refund/1',
        createdAt: null,
        processedAt: '2026-08-02T10:01:00.000Z',
        updatedAt: '2026-08-02T10:02:00.000Z',
        totalRefundedSet: money('49.50'),
      },
    ],
  };
}

function lineItemLine(id = 'gid://shopify/LineItem/1') {
  return {
    id,
    __parentId: 'gid://shopify/Order/1',
    sku: 'HOODIE-BLK-L',
    title: 'Black Hoodie',
    variantTitle: 'Large',
    quantity: 2,
    currentQuantity: 1,
    refundableQuantity: 1,
    requiresShipping: true,
    restockable: true,
    product: { id: 'gid://shopify/Product/1' },
    variant: { id: 'gid://shopify/ProductVariant/1' },
    originalUnitPriceSet: money('50.00'),
    originalTotalSet: money('100.00'),
    discountedTotalSet: money('90.00'),
    discountedUnitPriceAfterAllDiscountsSet: money('45.00'),
    totalDiscountSet: money('10.00'),
    discountAllocations: [{ allocatedAmountSet: money('10.00') }],
  };
}

function refundResponse(options?: { hasNextPage?: boolean; id?: string }) {
  return {
    refund: {
      id: options?.id ?? 'gid://shopify/Refund/1',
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
            lineItem: { id: 'gid://shopify/LineItem/1' },
            location: null,
            priceSet: money('50.00'),
            subtotalSet: money('45.00'),
            totalTaxSet: money('4.50'),
          },
        ],
        pageInfo: {
          hasNextPage: options?.hasNextPage ?? false,
          endCursor: options?.hasNextPage ? 'refund-cursor-1' : null,
        },
      },
    },
  };
}

function transactionsResponse(options?: {
  hasNextPage?: boolean;
  nodes?: Array<{ id: string; status: string; kind?: string }>;
}) {
  return {
    refund: {
      id: 'gid://shopify/Refund/1',
      transactions: {
        nodes: (
          options?.nodes ?? [{ id: 'gid://shopify/OrderTransaction/1', status: 'SUCCESS' }]
        ).map((node) => ({
          id: node.id,
          kind: node.kind ?? 'REFUND',
          status: node.status,
          gateway: 'cash_on_delivery',
          createdAt: '2026-08-02T10:00:00.000Z',
          processedAt: null,
          parentTransaction: null,
          amountSet: money('49.50'),
        })),
        pageInfo: {
          hasNextPage: options?.hasNextPage ?? false,
          endCursor: options?.hasNextPage ? 'tx-cursor-1' : null,
        },
      },
    },
  };
}

function buildService(options?: {
  status?: Record<string, unknown>;
  lines?: unknown[];
  refundResponses?: unknown[];
  transactionResponses?: unknown[];
}) {
  const persistedOrder = {
    id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    lineItems: [
      {
        id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        shopifyLineItemId: 'gid://shopify/LineItem/1',
      },
    ],
  };
  const repository = {
    upsertOrderWithLineItems: vi.fn().mockResolvedValue(persistedOrder),
    upsertRefundWithLineItems: vi.fn().mockResolvedValue(true),
    announceHistoryRead: vi.fn().mockResolvedValue(undefined),
  } as unknown as ShopifyOrderRepository;

  const requestAdminGraphql = vi.fn();
  const refundResponses = options?.refundResponses ?? [refundResponse()];
  for (const response of [
    ...refundResponses,
    ...(options?.transactionResponses ?? [transactionsResponse()]),
  ]) {
    requestAdminGraphql.mockResolvedValueOnce(response);
  }
  const apiService = { requestAdminGraphql } as unknown as ShopifyApiService;

  const lines = options?.lines ?? [orderLine(), lineItemLine()];
  const bulkService = {
    startQuery: vi.fn().mockResolvedValue({
      id: 'gid://shopify/BulkOperation/1',
      status: 'CREATED',
    }),
    getStatus: vi.fn().mockResolvedValue(
      options?.status ?? {
        id: 'gid://shopify/BulkOperation/1',
        status: 'COMPLETED',
        errorCode: null,
        objectCount: '2',
        url: 'https://storage.example/orders.jsonl',
        partialDataUrl: null,
      },
    ),
    streamJsonl: async function* () {
      for (const line of lines) yield line;
    },
  } as unknown as ShopifyBulkService;

  return {
    repository,
    apiService,
    bulkService,
    service: new ShopifyOrderService(repository, apiService, bulkService),
  };
}

describe('ShopifyOrderService bulk history', () => {
  it('drops only the optional field Shopify denies, so the order backfill still starts', () => {
    const query = '{\n  orders {\n    sourceName\n    customer { id }\n    id\n  }\n}';
    expect(queryWithoutDeniedFields(query, 'Access denied for customer field. Required access: protected customer data')).not.toContain('customer');
    expect(queryWithoutDeniedFields(query, 'Access denied for customer field')).toContain('sourceName');
    expect(queryWithoutDeniedFields(query, 'Throttled')).toBe(query);
  });

  it('starts the backfill without the payment gateways when Shopify rejects that field, and keeps everything else', async () => {
    const { bulkService, service } = buildService();
    const startQuery = vi.mocked(bulkService.startQuery);
    startQuery.mockRejectedValueOnce(new AppError("Invalid bulk query: Field 'paymentGatewayNames' doesn't exist on type 'Order'", 502, 'SHOPIFY_BULK_REJECTED'));
    await service.startBulkBackfill(syncContext);
    const [first, second] = startQuery.mock.calls.map((call) => call[1]);
    expect(first).toContain('paymentGatewayNames');
    expect(second).toBe(first!.replace(/\n\s*paymentGatewayNames/, ''));
  });

  describe('with the customer and address fields switched on', () => {
    const original = { customer: env.SHOPIFY_ORDER_CUSTOMER_SYNC, region: env.SHOPIFY_ORDER_REGION_SYNC };
    afterEach(() => {
      env.SHOPIFY_ORDER_CUSTOMER_SYNC = original.customer;
      env.SHOPIFY_ORDER_REGION_SYNC = original.region;
    });
    const optional = ['paymentGatewayNames', 'customer { id }', 'shippingAddress', 'purchasingEntity'];
    const rejected = (message: string) => new AppError(message, 502, 'SHOPIFY_BULK_REJECTED');
    const start = () => {
      env.SHOPIFY_ORDER_CUSTOMER_SYNC = true;
      env.SHOPIFY_ORDER_REGION_SYNC = true;
      const { bulkService, service } = buildService();
      return { service, startQuery: vi.mocked(bulkService.startQuery) };
    };

    it('removes every field one message names at once', async () => {
      const { service, startQuery } = start();
      startQuery.mockRejectedValueOnce(rejected("Field 'paymentGatewayNames' doesn't exist on type 'Order'; Access denied for customer field.; Access denied for shippingAddress field.; Access denied for purchasingEntity field."));
      await service.startBulkBackfill(syncContext);
      expect(startQuery).toHaveBeenCalledTimes(2);
      for (const field of optional) {
        expect(startQuery.mock.calls[0]![1]).toContain(field);
        expect(startQuery.mock.calls[1]![1]).not.toContain(field);
      }
      expect(startQuery.mock.calls[1]![1]).toContain('customerJourneySummary');
    });

    it('starts after the fields are denied one at a time', async () => {
      const { service, startQuery } = start();
      for (const field of ['paymentGatewayNames', 'customer', 'shippingAddress', 'purchasingEntity']) startQuery.mockRejectedValueOnce(rejected(`Access denied for ${field} field.`));
      await expect(service.startBulkBackfill(syncContext)).resolves.toMatchObject({ status: 'CREATED' });
      expect(startQuery).toHaveBeenCalledTimes(5);
      for (const field of optional) expect(startQuery.mock.calls[4]![1]).not.toContain(field);
    });

    it('stops when the same field is denied again after it was removed', async () => {
      const { service, startQuery } = start();
      startQuery.mockRejectedValue(rejected('Access denied for customer field.'));
      await expect(service.startBulkBackfill(syncContext)).rejects.toMatchObject({ code: 'SHOPIFY_BULK_REJECTED' });
      expect(startQuery).toHaveBeenCalledTimes(2);
    });

    it('asks for no payment gateways, customer or address in basic mode', async () => {
      const { service, startQuery } = start();
      await service.startBulkBackfill(syncContext, { basic: true });
      for (const field of ['paymentGatewayNames', 'customer { id }', 'shippingAddress']) expect(startQuery.mock.calls[0]![1]).not.toContain(field);
    });
  });

  it('starts one Shopify bulk operation for order history', async () => {
    const { bulkService, service } = buildService();

    const result = await service.startBulkBackfill(syncContext);

    expect(result).toMatchObject({ id: 'gid://shopify/BulkOperation/1', status: 'CREATED' });
    expect(bulkService.startQuery).toHaveBeenCalledTimes(1);
  });

  it('returns running state without downloading the bulk file', async () => {
    const { repository, service } = buildService({
      status: {
        id: 'gid://shopify/BulkOperation/1',
        status: 'RUNNING',
        objectCount: '120',
        url: null,
      },
    });

    const result = await service.inspectBulkBackfill(syncContext, 'gid://shopify/BulkOperation/1');

    expect(result).toEqual({ state: 'RUNNING', providerStatus: 'RUNNING', objectCount: '120' });
    expect(repository.upsertOrderWithLineItems).not.toHaveBeenCalled();
  });

  it('announces a history that was read, and an announcement that fails does not fail the import', async () => {
    const { repository, service } = buildService();
    vi.mocked(repository.announceHistoryRead).mockRejectedValueOnce(new Error('no connection'));
    await expect(service.inspectBulkBackfill(syncContext, 'gid://shopify/BulkOperation/1')).resolves.toMatchObject({ state: 'COMPLETED' });
    expect(repository.announceHistoryRead).toHaveBeenCalledTimes(1);
  });

  it('streams order history, reconstructs line items, and hydrates refunds only where Shopify bulk cannot', async () => {
    const { repository, apiService, service } = buildService();

    const result = await service.inspectBulkBackfill(syncContext, 'gid://shopify/BulkOperation/1');

    expect(result).toEqual({
      state: 'COMPLETED',
      providerStatus: 'COMPLETED',
      recordsRead: 4,
      recordsWritten: 4,
      breakdown: { orders: 1, lineItems: 1, refunds: 1, refundLineItems: 1 },
    });
    expect(repository.upsertOrderWithLineItems).toHaveBeenCalledWith(
      syncContext.storeId,
      expect.objectContaining({
        id: 'gid://shopify/Order/1',
        sourceName: 'web',
        test: false,
        lineItems: [expect.objectContaining({ id: 'gid://shopify/LineItem/1' })],
      }),
    );
    expect(repository.upsertRefundWithLineItems).toHaveBeenCalledTimes(1);
    expect(apiService.requestAdminGraphql).toHaveBeenCalledTimes(2);
  });

  it('paginates only the rare refund-line overflow that Shopify bulk cannot represent', async () => {
    const secondRefundPage = refundResponse();
    const { repository, apiService, service } = buildService({
      refundResponses: [refundResponse({ hasNextPage: true }), secondRefundPage],
    });

    const result = await service.inspectBulkBackfill(syncContext, 'gid://shopify/BulkOperation/1');

    expect(result.state).toBe('COMPLETED');
    expect(apiService.requestAdminGraphql).toHaveBeenCalledTimes(3);
    const refund = vi.mocked(repository.upsertRefundWithLineItems).mock.calls[0]?.[2];
    expect(refund?.refundLineItems.nodes).toHaveLength(2);
  });

  it('loads every refund transaction page and keeps each status as Shopify reports it', async () => {
    const { repository, apiService, service } = buildService({
      transactionResponses: [
        transactionsResponse({
          hasNextPage: true,
          nodes: [{ id: 'gid://shopify/OrderTransaction/1', status: 'PENDING' }],
        }),
        transactionsResponse({
          nodes: [
            { id: 'gid://shopify/OrderTransaction/2', status: 'FAILURE' },
            { id: 'gid://shopify/OrderTransaction/3', status: 'AWAITING_RESPONSE' },
          ],
        }),
      ],
    });

    const result = await service.inspectBulkBackfill(syncContext, 'gid://shopify/BulkOperation/1');

    expect(result.state).toBe('COMPLETED');
    expect(apiService.requestAdminGraphql).toHaveBeenCalledTimes(3);
    const refund = vi.mocked(repository.upsertRefundWithLineItems).mock.calls[0]?.[2];
    expect(refund?.transactions?.map((t) => t.status)).toEqual([
      'PENDING',
      'FAILURE',
      'AWAITING_RESPONSE',
    ]);
  });

  it('fails instead of reporting a partial refund history when transaction paging breaks', async () => {
    const { service } = buildService({
      transactionResponses: [
        { ...transactionsResponse({ hasNextPage: true }) },
        transactionsResponse({ hasNextPage: true }),
      ],
    });
    await expect(
      service.inspectBulkBackfill(syncContext, 'gid://shopify/BulkOperation/1'),
    ).rejects.toMatchObject({ code: 'SHOPIFY_BAD_RESPONSE' });
  });

  it('rejects a malformed JSONL parent relationship', async () => {
    const badLine = { ...lineItemLine(), __parentId: 'gid://shopify/Order/999' };
    const { service } = buildService({ lines: [orderLine(), badLine] });

    await expect(
      service.inspectBulkBackfill(syncContext, 'gid://shopify/BulkOperation/1'),
    ).rejects.toMatchObject({ code: 'SHOPIFY_ORDER_INCONSISTENT' });
  });

  it('surfaces terminal Shopify bulk failures without importing partial data', async () => {
    const { repository, service } = buildService({
      status: {
        id: 'gid://shopify/BulkOperation/1',
        status: 'FAILED',
        errorCode: 'TIMEOUT',
        partialDataUrl: 'https://storage.example/partial.jsonl',
      },
    });

    const result = await service.inspectBulkBackfill(syncContext, 'gid://shopify/BulkOperation/1');

    expect(result).toEqual({ state: 'FAILED', providerStatus: 'FAILED', errorCode: 'TIMEOUT' });
    expect(repository.upsertOrderWithLineItems).not.toHaveBeenCalled();
  });

  it('treats a completed bulk operation with no result URL as an empty successful history', async () => {
    const { repository, service } = buildService({
      status: {
        id: 'gid://shopify/BulkOperation/1',
        status: 'COMPLETED',
        errorCode: null,
        objectCount: '0',
        url: null,
        partialDataUrl: null,
      },
    });

    const result = await service.inspectBulkBackfill(syncContext, 'gid://shopify/BulkOperation/1');

    expect(result).toEqual({
      state: 'COMPLETED',
      providerStatus: 'COMPLETED',
      recordsRead: 0,
      recordsWritten: 0,
      breakdown: { orders: 0, lineItems: 0, refunds: 0, refundLineItems: 0 },
    });
    expect(repository.upsertOrderWithLineItems).not.toHaveBeenCalled();
  });
});
