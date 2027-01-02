import { env } from '../../../config/env.js';
import { AppError } from '../../../errors/app-error.js';
import { logger } from '../../../lib/logger.js';
import { notifyOrderSaved } from '../../integrations/index.js';
import type { ShopifyBulkService } from '../bulk/shopify-bulk.service.js';
import type { ShopifyApiService } from '../shared/shopify-api.service.js';
import type { ShopifyRequestContext, ShopifySyncContext } from '../shopify.types.js';
import { paginateShopifyConnection } from '../shopify.utils.js';
import {
  ORDER_DETAILS_QUERY,
  ORDER_HISTORY_BULK_QUERY,
  ORDER_TRACKING_QUERY,
  REFUND_DETAILS_QUERY,
  REFUND_TRANSACTIONS_QUERY,
  UPDATED_ORDERS_QUERY,
} from './shopify-order.queries.js';
import { withOrderCustomerFields } from './shopify-order.customer-fields.js';
import { queryWithoutDeniedFields, runWithoutDeniedFields, withoutOrderVisits } from './shopify-order.optional-fields.js';
import { withoutOrderPaymentGateways } from './shopify-order.payment-fields.js';
import { withOrderRegionFields } from './shopify-order.region-fields.js';
import { currentShippingTax, refundedShippingOf, forApiVersion } from './shopify-order.tax-fields.js';
import { orderTrackingNumbers } from './shopify-order.tracking-fields.js';

import type { ShopifyOrderRepository } from './shopify-order.repository.js';
import {
  shopifyBulkOrderLineItemSchema,
  shopifyBulkShippingLineSchema,
  shopifyOrderDetailsSchema,
  shopifyOrderHeaderSchema,
  shopifyOrderTrackingConnectionSchema,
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

/** Shopify accepts the order query with its tax fields at this size. A larger one could be too expensive, and the tax would never be read. */
const DETAIL_PAGE_SIZE = 100;
const UPDATED_ORDER_PAGE_SIZE = 100;
/** At most this many pages of orders are read for their tracking numbers in one pass, newest first. */
const TRACKING_MAX_PAGES = 50;
const RECONCILIATION_OVERLAP_MS = 5 * 60_000;

export class ShopifyOrderService {
  constructor(
    private readonly repository: ShopifyOrderRepository,
    private readonly apiService: ShopifyApiService,
    private readonly bulkService: ShopifyBulkService,
  ) {}

  /**
   * Starts the order-history export. Optional fields Shopify denies (a store without protected customer data approval)
   * are dropped, so the orders still import without them. `basic` asks for no customer, address or payment gateways.
   */
  async startBulkBackfill(input: ShopifySyncContext, options: { basic?: boolean; withoutAddress?: boolean } = {}) {
    const query = options.basic ? withoutOrderPaymentGateways(ORDER_HISTORY_BULK_QUERY) : regionQuery(ORDER_HISTORY_BULK_QUERY, options.withoutAddress);
    return (await runWithoutDeniedFields(forApiVersion(query, input.apiVersion), (current) => this.bulkService.startQuery(input, current))).data;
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
      // Only a wake-up call: the daily pass finds the store too, so it never fails an import that succeeded.
      await this.repository.announceHistoryRead().catch((err: unknown) => logger.warn({ err, storeId: input.storeId }, 'The VAT check was not woken; the daily pass covers it'));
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

    // Refunds read before Metrico asked for their shipping: without it, money given back on an order cannot be counted.
    for (const refund of (await this.repository.findRefundsWithoutShippingRead?.(input.storeId)) ?? []) {
      const loaded = await this.loadRefund(input, { id: refund.shopifyRefundId });
      await this.saveRefundedShipping(input.storeId, loaded, loaded.refundShippingLines);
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

    await this.readTracking(input);
    return result;
  }

  /** Tracking numbers for stores with parcels that wait for an order. Only a help for matching: it never fails a sync. */
  private async readTracking(input: ShopifyRequestContext): Promise<void> {
    try {
      const window = await this.repository.trackingWindow?.(input.storeId);
      if (!window) return;
      const filter = [`created_at:>='${window.from.toISOString()}'`, ...(window.to ? [`created_at:<='${window.to.toISOString()}'`] : [])].join(' ');
      const pages = paginateShopifyConnection(async (cursor) => {
        const data = await this.apiService.requestAdminGraphql<ShopifyUpdatedOrdersQueryData>({
          shop: input.shop, accessToken: input.accessToken, apiVersion: input.apiVersion, connectionId: input.connectionId, storeId: input.storeId,
          query: ORDER_TRACKING_QUERY,
          variables: { first: UPDATED_ORDER_PAGE_SIZE, after: cursor, query: filter },
        });
        return shopifyOrderTrackingConnectionSchema.parse(data.orders);
      });
      let read = 0;
      for await (const orders of pages) {
        const changed = await this.repository.saveTracking(input.storeId, orders.map((o) => ({ shopifyOrderId: o.id, numbers: orderTrackingNumbers(o.fulfillments) })));
        for (const order of changed) await this.announce(input.storeId, order);
        read += 1;
        if (read >= TRACKING_MAX_PAGES) {
          // The rest is older; the next sync goes on from there.
          const oldest = orders.at(-1);
          if (oldest) await this.repository.markTrackingRead(input.storeId, new Date(oldest.createdAt), window.to);
          return;
        }
      }
      await this.repository.markTrackingRead(input.storeId, window.from, window.to);
    } catch (err) {
      logger.warn({ err, storeId: input.storeId }, 'Tracking numbers could not be read; parcels match by order number until the next sync');
    }
  }

  private announce(storeId: string, order: { name: string; shopifyOrderId: string; trackingNumbers: string[] }) {
    return notifyOrderSaved(storeId, order, (err) => logger.warn({ err, storeId }, 'Parcels could not be matched to a saved order; the daily pass covers it'));
  }

  async reconcileOrder(
    input: ShopifyRequestContext,
    orderId: string,
  ): Promise<{ found: boolean; result?: ShopifyOrderBackfillResult }> {
    let cursor: string | null = null;
    const seenCursors = new Set<string>();
    let header: (ShopifyOrderHeader & Pick<ShopifyImportedOrder, 'shippingLines'>) | null = null;
    const lineItems: ShopifyImportedOrder['lineItems'] = [];

    let query = forApiVersion(
      regionQuery(
        input.apiVersion >= '2026-07'
          ? ORDER_DETAILS_QUERY
          : ORDER_DETAILS_QUERY.replace('      checkoutToken\n', ''),
      ),
      input.apiVersion,
    );

    while (true) {
      const accepted = await runWithoutDeniedFields(
        query,
        (current) =>
          this.apiService.requestAdminGraphql<ShopifyOrderQueryData>({
            shop: input.shop,
            accessToken: input.accessToken,
            apiVersion: input.apiVersion,
            connectionId: input.connectionId,
            storeId: input.storeId,
            query: current,
            variables: { id: orderId, first: DETAIL_PAGE_SIZE, after: cursor },
          }),
        (current, error) => {
          if (error.code !== 'SHOPIFY_GRAPHQL_FAILED') return current;
          // An error that names no optional field we still ask for: the journey visits are the last thing to go without.
          const allowed = queryWithoutDeniedFields(current, error.message);
          return allowed === current ? withoutOrderVisits(current) : allowed;
        },
      );
      query = accepted.query;
      const data = accepted.data;
      if (!data.order) return { found: false };

      const parsed = shopifyOrderDetailsSchema.safeParse(data.order);
      if (!parsed.success || parsed.data.id !== orderId) {
        throw new AppError(
          'Shopify order webhook reconciliation returned an unexpected shape',
          502,
          'SHOPIFY_BAD_RESPONSE',
        );
      }

      const { lineItems: page, shippingLines, ...orderHeader } = parsed.data;
      header ??= {
        ...orderHeader,
        ...(shippingLines ? { shippingLines: shippingLines.pageInfo.hasNextPage ? null : shippingLines.nodes } : {}),
      };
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
        // The file has no row for "no shipping lines", and does not say whether they were asked for. Without a shipping
        // charge that makes no difference: there is no tax on it. With a charge and no rows the tax stays not read.
        if (Number(order.data.currentShippingPriceSet.shopMoney.amount) === 0) currentOrder.shippingLines = [];
        continue;
      }

      const shippingLine = shopifyBulkShippingLineSchema.safeParse(rawLine);
      if (shippingLine.success) {
        const { __parentId, ...line } = shippingLine.data;
        this.assertParent(currentOrder, __parentId);
        (currentOrder.shippingLines ??= []).push(line);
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
      const { __parentId, ...item } = lineItem.data;
      this.assertParent(currentOrder, __parentId);
      currentOrder.lineItems.push(item);
    }

    if (currentOrder) await this.persistOrder(input, currentOrder, result);
    return result;
  }

  private assertParent(order: ShopifyImportedOrder | null, parentId: string): asserts order is ShopifyImportedOrder {
    if (order?.id === parentId) return;
    throw new AppError(
      'Shopify order bulk file contained an invalid parent relationship',
      502,
      'SHOPIFY_ORDER_INCONSISTENT',
    );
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

    const refundedShipping: Array<ShopifyRefund['refundShippingLines']> = [];
    for (const refundHeader of order.refunds) {
      const { refundShippingLines, ...refund } = await this.loadRefund(input, refundHeader);
      refundedShipping.push(refundShippingLines);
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

      await this.saveRefundedShipping(input.storeId, refund, refundShippingLines);

      result.breakdown.refunds += 1;
      result.breakdown.refundLineItems += refund.refundLineItems.nodes.length;
      result.recordsRead += 1 + refund.refundLineItems.nodes.length;
      result.recordsWritten += 1 + refund.refundLineItems.nodes.length;
    }

    // Until here an order with refunds has no shipping tax: which part of it went back is only known from every refund.
    if (order.shippingLines !== undefined && order.refunds.length > 0) {
      const tax = currentShippingTax({
        currencyCode: order.currencyCode,
        taxesIncluded: order.taxesIncluded,
        shipping: order.currentShippingPriceSet.shopMoney,
        lines: order.shippingLines,
        refunds: refundedShipping,
      });
      if (tax !== null) await this.repository.saveShippingTax(input.storeId, persistedOrder.id, tax);
    }

    await this.announce(input.storeId, { name: order.name, shopifyOrderId: order.id, trackingNumbers: orderTrackingNumbers(order.fulfillments ?? []) });
  }

  private async saveRefundedShipping(storeId: string, refund: Pick<ShopifyRefund, 'id' | 'totalRefundedSet'>, lines: ShopifyRefund['refundShippingLines']) {
    const shipping = refundedShippingOf(lines, refund.totalRefundedSet.shopMoney.currencyCode);
    if (shipping) await this.repository.saveRefundedShipping(storeId, refund.id, shipping);
  }

  private async loadRefund(
    input: ShopifyRequestContext,
    header: Pick<ShopifyOrderHeader['refunds'][number], 'id'>,
  ): Promise<ShopifyRefund> {
    const nodes: ShopifyRefund['refundLineItems']['nodes'] = [];
    const seenCursors = new Set<string>();
    let cursor: string | null = null;
    let hydratedRefund: ShopifyRefund | null = null;
    let query = REFUND_DETAILS_QUERY;

    while (true) {
      const accepted = await runWithoutDeniedFields(query, (current) =>
        this.apiService.requestAdminGraphql<ShopifyRefundQueryData>({
          shop: input.shop,
          accessToken: input.accessToken,
          apiVersion: input.apiVersion,
          connectionId: input.connectionId,
          storeId: input.storeId,
          query: current,
          variables: {
            refundId: header.id,
            first: DETAIL_PAGE_SIZE,
            after: cursor,
          },
        }),
      );
      query = accepted.query;
      const data = accepted.data;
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
