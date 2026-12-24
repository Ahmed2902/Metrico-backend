import { env } from '../../../config/env.js';
import { AppError } from '../../../errors/app-error.js';
import type { ShopifyBulkService } from '../bulk/shopify-bulk.service.js';
import type { ShopifyApiService } from '../shared/shopify-api.service.js';
import type { ShopifyRequestContext, ShopifySyncContext } from '../shopify.types.js';
import { paginateShopifyConnection } from '../shopify.utils.js';
import {
  ORDER_DETAILS_QUERY,
  ORDER_HISTORY_BULK_QUERY,
  REFUND_DETAILS_QUERY,
  REFUND_TRANSACTIONS_QUERY,
  UPDATED_ORDERS_QUERY,
} from './shopify-order.queries.js';
import { withOrderCustomerFields, withoutOrderCustomerFields } from './shopify-order.customer-fields.js';
import { paymentGatewaysRejected, withoutOrderPaymentGateways } from './shopify-order.payment-fields.js';
import { withOrderRegionFields, withoutOrderRegionFields } from './shopify-order.region-fields.js';

import type { ShopifyOrderRepository } from './shopify-order.repository.js';
import {
  shopifyBulkOrderLineItemSchema,
  shopifyOrderDetailsSchema,
  shopifyOrderHeaderSchema,
  shopifyRefundQuerySchema,
  shopifyRefundTransactionsQuerySchema,
  shopifyUpdatedOrderConnectionSchema,
  type ShopifyOrderHeader,
  type ShopifyRefund,
  type ShopifyRefundTransaction,
} from './shopify-order.schema.js';
import type {
  ShopifyImportedOrder,
  ShopifyOrderBackfillInspection,
  ShopifyOrderBackfillResult,
  ShopifyOrderQueryData,
  ShopifyOrderReconciliationResult,
  ShopifyRefundQueryData,
  ShopifyUpdatedOrdersQueryData,
} from './shopify-order.types.js';

/** The detail query, with the region fields only when the owner has switched region sync on. */
const regionQuery = (query: string, withoutAddress = false) => {
  const withRegion = env.SHOPIFY_ORDER_REGION_SYNC && !withoutAddress ? withOrderRegionFields(query) : query;
  return env.SHOPIFY_ORDER_CUSTOMER_SYNC ? withOrderCustomerFields(withRegion) : withRegion;
};

/** The query with the optional customer, address or payment gateway selection removed when Shopify says that field is denied. */
export function queryWithoutDeniedFields(query: string, message: string): string {
  if (paymentGatewaysRejected(message)) return withoutOrderPaymentGateways(query);
  const withoutCustomer = /Access denied for customer field/i.test(message) ? withoutOrderCustomerFields(query) : query;
  return /Access denied for shippingAddress field/i.test(message) ? withoutOrderRegionFields(withoutCustomer) : withoutCustomer;
}

const DETAIL_PAGE_SIZE = 250;
const UPDATED_ORDER_PAGE_SIZE = 100;
const RECONCILIATION_OVERLAP_MS = 5 * 60_000;

export class ShopifyOrderService {
  constructor(
    private readonly repository: ShopifyOrderRepository,
    private readonly apiService: ShopifyApiService,
    private readonly bulkService: ShopifyBulkService,
  ) {}

  /**
   * Starts the order-history export. Optional customer and address fields are dropped when Shopify denies them (a store
   * without protected customer data approval), so the orders still import without them.
   */
  async startBulkBackfill(input: ShopifySyncContext, options: { basic?: boolean; withoutAddress?: boolean } = {}) {
    let query = options.basic ? ORDER_HISTORY_BULK_QUERY : regionQuery(ORDER_HISTORY_BULK_QUERY, options.withoutAddress);
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.bulkService.startQuery(input, query);
      } catch (error) {
        const fallback = queryWithoutDeniedFields(query, error instanceof AppError ? error.message : '');
        if (attempt >= 2 || fallback === query) throw error;
        query = fallback;
      }
    }
  }

  async inspectBulkBackfill(
    input: ShopifySyncContext,
    operationId: string,
  ): Promise<ShopifyOrderBackfillInspection> {
    const operation = await this.bulkService.getStatus(input, operationId);
    const providerStatus = operation.status.toUpperCase();

    if (['CREATED', 'RUNNING', 'CANCELING'].includes(providerStatus)) {
      return {
        state: 'RUNNING',
        providerStatus,
        objectCount: operation.objectCount ?? null,
      };
    }

    if (providerStatus === 'COMPLETED') {
      const result = operation.url
        ? await this.importBulkResult(input, operation.url)
        : this.emptyResult();
      return {
        state: 'COMPLETED',
        providerStatus: 'COMPLETED',
        ...result,
      };
    }

    if (['FAILED', 'CANCELED', 'EXPIRED'].includes(providerStatus)) {
      return {
        state: 'FAILED',
        providerStatus,
        errorCode: operation.errorCode ?? null,
      };
    }

    throw new AppError(
      `Shopify returned unknown bulk-operation status ${operation.status}`,
      502,
      'SHOPIFY_BAD_RESPONSE',
    );
  }

  async reconcileUpdatedOrders(
    input: ShopifyRequestContext,
    since: Date,
  ): Promise<ShopifyOrderReconciliationResult> {
    const result: ShopifyOrderReconciliationResult = {
      ...this.emptyResult(),
      ordersScanned: 0,
      ordersReconciled: 0,
    };
    const watermark = new Date(Math.max(0, since.getTime() - RECONCILIATION_OVERLAP_MS));
    const search = `updated_at:>'${watermark.toISOString()}'`;

    const pages = paginateShopifyConnection(async (cursor) => {
      const data = await this.apiService.requestAdminGraphql<ShopifyUpdatedOrdersQueryData>({
        shop: input.shop,
        accessToken: input.accessToken,
        apiVersion: input.apiVersion,
        connectionId: input.connectionId,
        storeId: input.storeId,
        query: UPDATED_ORDERS_QUERY,
        variables: {
          first: UPDATED_ORDER_PAGE_SIZE,
          after: cursor,
          query: search,
        },
      });
      const parsed = shopifyUpdatedOrderConnectionSchema.safeParse(data.orders);
      if (!parsed.success) {
        throw new AppError(
          'Shopify updated orders query returned an unexpected shape',
          502,
          'SHOPIFY_BAD_RESPONSE',
        );
      }
      return parsed.data;
    });

    for await (const orders of pages) {
      result.ordersScanned += orders.length;
      for (const order of orders) {
        const reconciled = await this.reconcileOrder(input, order.id);
        if (!reconciled.found || !reconciled.result) continue;
        result.ordersReconciled += 1;
        result.recordsRead += reconciled.result.recordsRead;
        result.recordsWritten += reconciled.result.recordsWritten;
        result.breakdown.orders += reconciled.result.breakdown.orders;
        result.breakdown.lineItems += reconciled.result.breakdown.lineItems;
        result.breakdown.refunds += reconciled.result.breakdown.refunds;
        result.breakdown.refundLineItems += reconciled.result.breakdown.refundLineItems;
      }
    }

    // Journey readiness can change without a new order update. Retry a bounded recent cohort.
    const pending = (await this.repository.findPendingJourneyOrders?.(input.storeId)) ?? [];
    for (const order of pending) {
      const reconciled = await this.reconcileOrder(input, order.shopifyOrderId);
      result.ordersScanned += 1;
      if (!reconciled.found || !reconciled.result) continue;
      result.ordersReconciled += 1;
      result.recordsRead += reconciled.result.recordsRead;
      result.recordsWritten += reconciled.result.recordsWritten;
      for (const key of ['orders', 'lineItems', 'refunds', 'refundLineItems'] as const)
        result.breakdown[key] += reconciled.result.breakdown[key];
    }

    return result;
  }

  async reconcileOrder(
    input: ShopifyRequestContext,
    orderId: string,
  ): Promise<{ found: boolean; result?: ShopifyOrderBackfillResult }> {
    let cursor: string | null = null;
    const seenCursors = new Set<string>();
    let header: ShopifyOrderHeader | null = null;
    const lineItems: ShopifyImportedOrder['lineItems'] = [];

    while (true) {
      const request = {
        shop: input.shop,
        accessToken: input.accessToken,
        apiVersion: input.apiVersion,
        connectionId: input.connectionId,
        storeId: input.storeId,
        query: regionQuery(
          input.apiVersion >= '2026-07'
            ? ORDER_DETAILS_QUERY
            : ORDER_DETAILS_QUERY.replace('      checkoutToken\n', ''),
        ),
        variables: { id: orderId, first: DETAIL_PAGE_SIZE, after: cursor },
      };
      let data: ShopifyOrderQueryData;
      try {
        data = await this.apiService.requestAdminGraphql<ShopifyOrderQueryData>(request);
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== 'SHOPIFY_GRAPHQL_FAILED') throw error;
        // Customer permissions can deny optional B2B metadata while order access is valid.
        // Preserve attribution fields when only purchasingEntity was denied.
        const purchasingEntityDenied = /Access denied for purchasingEntity field/i.test(
          error.message,
        );
        const addressDenied = /Access denied for shippingAddress field/i.test(error.message);
        const customerDenied = /Access denied for customer field/i.test(error.message);
        const fallbackQuery = paymentGatewaysRejected(error.message)
          ? withoutOrderPaymentGateways(request.query)
          : customerDenied
          ? withoutOrderCustomerFields(request.query)
          : addressDenied
          ? withoutOrderRegionFields(request.query)
          : purchasingEntityDenied
          ? request.query.replace(/\s*purchasingEntity\s*\{\s*__typename\s*\}/g, '')
          : request.query.replace(/\s*(?:firstVisit|lastVisit)\s*\{[^}]+\{[^}]+\}\s*\}/g, '');
        data = await this.apiService.requestAdminGraphql<ShopifyOrderQueryData>({
          ...request,
          query: fallbackQuery,
        });
      }
      if (!data.order) return { found: false };

      const parsed = shopifyOrderDetailsSchema.safeParse(data.order);
      if (!parsed.success || parsed.data.id !== orderId) {
        throw new AppError(
          'Shopify order webhook reconciliation returned an unexpected shape',
          502,
          'SHOPIFY_BAD_RESPONSE',
        );
      }

      const { lineItems: page, ...orderHeader } = parsed.data;
      header ??= orderHeader;
      lineItems.push(...page.nodes);

      if (!page.pageInfo.hasNextPage) break;
      const nextCursor = page.pageInfo.endCursor;
      if (!nextCursor || seenCursors.has(nextCursor)) {
        throw new AppError(
          'Shopify order pagination returned an invalid cursor',
          502,
          'SHOPIFY_BAD_PAGINATION',
        );
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }

    if (!header) return { found: false };
    const result = this.emptyResult();
    await this.persistOrder(input, { ...header, lineItems }, result);
    return { found: true, result };
  }

  private async importBulkResult(
    input: ShopifySyncContext,
    url: string,
  ): Promise<ShopifyOrderBackfillResult> {
    const result = this.emptyResult();
    let currentOrder: ShopifyImportedOrder | null = null;

    for await (const rawLine of this.bulkService.streamJsonl(url)) {
      const order = shopifyOrderHeaderSchema.safeParse(rawLine);
      if (order.success) {
        if (currentOrder) await this.persistOrder(input, currentOrder, result);
        currentOrder = { ...order.data, lineItems: [] };
        continue;
      }

      const lineItem = shopifyBulkOrderLineItemSchema.safeParse(rawLine);
      if (!lineItem.success) {
        throw new AppError(
          'Shopify order bulk file contained an unexpected record',
          502,
          'SHOPIFY_BAD_RESPONSE',
        );
      }
      if (!currentOrder || lineItem.data.__parentId !== currentOrder.id) {
        throw new AppError(
          'Shopify order bulk file contained an invalid parent relationship',
          502,
          'SHOPIFY_ORDER_INCONSISTENT',
        );
      }

      const { __parentId: _parentId, ...item } = lineItem.data;
      currentOrder.lineItems.push(item);
    }

    if (currentOrder) await this.persistOrder(input, currentOrder, result);
    return result;
  }

  private async persistOrder(
    input: ShopifyRequestContext,
    order: ShopifyImportedOrder,
    result: ShopifyOrderBackfillResult,
  ): Promise<void> {
    const persistedOrder = await this.repository.upsertOrderWithLineItems(input.storeId, order);
    if (!persistedOrder) return;

    result.breakdown.orders += 1;
    result.breakdown.lineItems += order.lineItems.length;
    result.recordsRead += 1 + order.lineItems.length;
    result.recordsWritten += 1 + order.lineItems.length;

    for (const refundHeader of order.refunds) {
      const refund = await this.loadRefund(input, refundHeader);
      const persisted = await this.repository.upsertRefundWithLineItems(
        input.storeId,
        persistedOrder,
        refund,
      );
      if (!persisted) {
        throw new AppError(
          'Shopify refund references an order line item that was not synchronized',
          502,
          'SHOPIFY_ORDER_INCONSISTENT',
        );
      }

      result.breakdown.refunds += 1;
      result.breakdown.refundLineItems += refund.refundLineItems.nodes.length;
      result.recordsRead += 1 + refund.refundLineItems.nodes.length;
      result.recordsWritten += 1 + refund.refundLineItems.nodes.length;
    }
  }

  private async loadRefund(
    input: ShopifyRequestContext,
    header: ShopifyOrderHeader['refunds'][number],
  ): Promise<ShopifyRefund> {
    const nodes: ShopifyRefund['refundLineItems']['nodes'] = [];
    const seenCursors = new Set<string>();
    let cursor: string | null = null;
    let hydratedRefund: ShopifyRefund | null = null;

    while (true) {
      const data = await this.apiService.requestAdminGraphql<ShopifyRefundQueryData>({
        shop: input.shop,
        accessToken: input.accessToken,
        apiVersion: input.apiVersion,
        connectionId: input.connectionId,
        storeId: input.storeId,
        query: REFUND_DETAILS_QUERY,
        variables: {
          refundId: header.id,
          first: DETAIL_PAGE_SIZE,
          after: cursor,
        },
      });
      const parsed = shopifyRefundQuerySchema.safeParse(data);
      if (!parsed.success || !parsed.data.refund) {
        throw new AppError(
          'Shopify refund could not be loaded during order reconciliation',
          502,
          'SHOPIFY_ORDER_INCONSISTENT',
        );
      }
      if (parsed.data.refund.id !== header.id) {
        throw new AppError(
          'Shopify returned a different refund during order reconciliation',
          502,
          'SHOPIFY_ORDER_INCONSISTENT',
        );
      }

      hydratedRefund = parsed.data.refund;
      nodes.push(...hydratedRefund.refundLineItems.nodes);
      if (!hydratedRefund.refundLineItems.pageInfo.hasNextPage) break;

      const nextCursor = hydratedRefund.refundLineItems.pageInfo.endCursor;
      if (!nextCursor || seenCursors.has(nextCursor)) {
        throw new AppError(
          'Shopify refund pagination returned an invalid cursor',
          502,
          'SHOPIFY_BAD_RESPONSE',
        );
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }

    if (!hydratedRefund) {
      throw new AppError(
        'Shopify refund could not be loaded during order reconciliation',
        502,
        'SHOPIFY_ORDER_INCONSISTENT',
      );
    }

    return {
      ...hydratedRefund,
      refundLineItems: {
        nodes,
        pageInfo: hydratedRefund.refundLineItems.pageInfo,
      },
      transactions: await this.loadRefundTransactions(input, header.id),
    };
  }

  /** Pages through every refund transaction; an unusable cursor fails loudly, never half-loads. */
  private async loadRefundTransactions(
    input: ShopifyRequestContext,
    refundId: string,
  ): Promise<ShopifyRefundTransaction[]> {
    const transactions: ShopifyRefundTransaction[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | null = null;

    while (true) {
      const data = await this.apiService.requestAdminGraphql<unknown>({
        shop: input.shop,
        accessToken: input.accessToken,
        apiVersion: input.apiVersion,
        connectionId: input.connectionId,
        query: REFUND_TRANSACTIONS_QUERY,
        variables: { refundId, first: DETAIL_PAGE_SIZE, after: cursor },
      });
      const parsed = shopifyRefundTransactionsQuerySchema.safeParse(data);
      if (!parsed.success || !parsed.data.refund || parsed.data.refund.id !== refundId) {
        throw new AppError(
          'Shopify refund transactions could not be loaded during order reconciliation',
          502,
          'SHOPIFY_ORDER_INCONSISTENT',
        );
      }
      const page = parsed.data.refund.transactions;
      transactions.push(...page.nodes);
      if (!page.pageInfo.hasNextPage) return transactions;

      const nextCursor = page.pageInfo.endCursor;
      if (!nextCursor || seenCursors.has(nextCursor)) {
        throw new AppError(
          'Shopify refund transaction pagination returned an invalid cursor',
          502,
          'SHOPIFY_BAD_RESPONSE',
        );
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }
  }

  private emptyResult(): ShopifyOrderBackfillResult {
    return {
      recordsRead: 0,
      recordsWritten: 0,
      breakdown: {
        orders: 0,
        lineItems: 0,
        refunds: 0,
        refundLineItems: 0,
      },
    };
  }
}
