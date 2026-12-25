import type {
  ShopifyOrderHeader,
  ShopifyOrderLineItem,
  ShopifyShippingLine,
} from './shopify-order.schema.js';

export interface ShopifyRefundQueryData {
  refund: unknown;
}

export interface ShopifyOrderQueryData {
  order: unknown | null;
}

export interface ShopifyUpdatedOrdersQueryData {
  orders: unknown;
}

export type ShopifyImportedOrder = ShopifyOrderHeader & {
  lineItems: ShopifyOrderLineItem[];
  /** Every shipping line, or null when Shopify sent only a part of them. Absent: not asked for or not sent. Both leave the shipping tax not read. */
  shippingLines?: ShopifyShippingLine[] | null;
};

export interface PersistedShopifyOrder {
  id: string;
  lineItems: Array<{
    id: string;
    shopifyLineItemId: string;
  }>;
}

export interface ShopifyOrderBackfillBreakdown {
  orders: number;
  lineItems: number;
  refunds: number;
  refundLineItems: number;
}

export interface ShopifyOrderBackfillResult {
  recordsRead: number;
  recordsWritten: number;
  breakdown: ShopifyOrderBackfillBreakdown;
}

export interface ShopifyOrderReconciliationResult extends ShopifyOrderBackfillResult {
  ordersScanned: number;
  ordersReconciled: number;
}

export type ShopifyOrderBackfillInspection =
  | {
      state: 'RUNNING';
      providerStatus: string;
      objectCount: string | number | null;
    }
  | {
      state: 'FAILED';
      providerStatus: string;
      errorCode: string | null;
    }
  | ({
      state: 'COMPLETED';
      providerStatus: 'COMPLETED';
    } & ShopifyOrderBackfillResult);
