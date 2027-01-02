import { z } from 'zod';

const shopifyMoneySchema = z.object({
  amount: z.string(),
  currencyCode: z.string().min(1),
});

export const shopifyMoneyBagSchema = z.object({
  shopMoney: shopifyMoneySchema,
  presentmentMoney: shopifyMoneySchema,
});

const pageInfoSchema = z.object({
  hasNextPage: z.boolean(),
  endCursor: z.string().nullable(),
});

const discountAllocationSchema = z
  .object({
    allocatedAmountSet: shopifyMoneyBagSchema,
  })
  .passthrough();

/** Shopify's exact tax amounts, in shop money. Missing stays missing (stored as null): an empty list says "no tax". */
const taxLinesSchema = z
  .array(
    z.object({
      priceSet: z.object({ shopMoney: shopifyMoneySchema }),
      channelLiable: z.boolean().nullable().optional(),
      // The name and rate of the tax, for the VAT page (docs/VAT.md). Orders read before 27 December 2026 have neither.
      title: z.string().nullable().optional(),
      ratePercentage: z.number().nullable().optional(),
    }),
  )
  .nullable()
  .optional();

export const shopifyOrderLineItemSchema = z.object({
  id: z.string().min(1),
  sku: z.string().nullable().optional(),
  title: z.string(),
  variantTitle: z.string().nullable().optional(),
  quantity: z.number().int(),
  currentQuantity: z.number().int(),
  refundableQuantity: z.number().int().nullable().optional(),
  requiresShipping: z.boolean(),
  restockable: z.boolean(),
  product: z.object({ id: z.string().min(1) }).nullable().optional(),
  variant: z.object({ id: z.string().min(1) }).nullable().optional(),
  originalUnitPriceSet: shopifyMoneyBagSchema,
  originalTotalSet: shopifyMoneyBagSchema,
  discountedTotalSet: shopifyMoneyBagSchema,
  discountedUnitPriceAfterAllDiscountsSet: shopifyMoneyBagSchema,
  totalDiscountSet: shopifyMoneyBagSchema,
  // Missing stays missing (stored as null): an empty list would claim that Shopify gave the line no discount.
  discountAllocations: z.array(discountAllocationSchema).optional(),
  taxLines: taxLinesSchema,
  priceAfterAllDiscountsBeforeTaxesSet: shopifyMoneyBagSchema.nullable().optional(),
});

export const shopifyOrderLineItemConnectionSchema = z.object({
  nodes: z.array(shopifyOrderLineItemSchema),
  pageInfo: pageInfoSchema,
});

export const shopifyBulkOrderLineItemSchema = shopifyOrderLineItemSchema.extend({
  __parentId: z.string().min(1),
});

export const shopifyShippingLineSchema = z.object({
  id: z.string().min(1).nullable().optional(),
  isRemoved: z.boolean(),
  taxLines: taxLinesSchema,
});

/** `isRemoved` is asked for on shipping lines only, so a line item can never pass as one, nor the other way round. */
export const shopifyBulkShippingLineSchema = shopifyShippingLineSchema.extend({ __parentId: z.string().min(1) });

export const shopifyRefundHeaderSchema = z.object({
  id: z.string().min(1),
  createdAt: z.string().datetime().nullable().optional(),
  processedAt: z.string().datetime().nullable().optional(),
  updatedAt: z.string().datetime().nullable().optional(),
  totalRefundedSet: shopifyMoneyBagSchema,
});

export const shopifyRefundLineItemSchema = z.object({
  id: z.string().min(1).nullable().optional(),
  quantity: z.number().int(),
  restocked: z.boolean(),
  restockType: z.string().min(1),
  lineItem: z.object({ id: z.string().min(1) }),
  location: z.object({ id: z.string().min(1) }).nullable().optional(),
  priceSet: shopifyMoneyBagSchema,
  subtotalSet: shopifyMoneyBagSchema,
  totalTaxSet: shopifyMoneyBagSchema,
});

export const shopifyRefundLineItemConnectionSchema = z.object({
  nodes: z.array(shopifyRefundLineItemSchema),
  pageInfo: pageInfoSchema,
});

export const shopifyRefundTransactionSchema = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  status: z.string().min(1),
  gateway: z.string().nullable().optional(),
  amountSet: shopifyMoneyBagSchema,
  parentTransaction: z.object({ id: z.string().min(1) }).nullable().optional(),
  createdAt: z.string().datetime().nullable().optional(),
  processedAt: z.string().datetime().nullable().optional(),
});

export const shopifyRefundTransactionConnectionSchema = z.object({
  nodes: z.array(shopifyRefundTransactionSchema),
  pageInfo: pageInfoSchema,
});

export const shopifyRefundTransactionsQuerySchema = z.object({
  refund: z
    .object({ id: z.string().min(1), transactions: shopifyRefundTransactionConnectionSchema })
    .nullable(),
});

export const shopifyRefundSchema = shopifyRefundHeaderSchema.extend({
  refundLineItems: shopifyRefundLineItemConnectionSchema,
  refundShippingLines: z
    .object({
      nodes: z.array(
        z.object({
          shippingLine: z.object({ id: z.string().min(1).nullable().optional() }).nullable().optional(),
          subtotalAmountSet: shopifyMoneyBagSchema.nullable().optional(),
          taxAmountSet: shopifyMoneyBagSchema.nullable().optional(),
        }),
      ),
      pageInfo: z.object({ hasNextPage: z.boolean() }),
    })
    .optional(),
  /** Loaded by a separate paginated query; absent on records stored before transactions existed. */
  transactions: z.array(shopifyRefundTransactionSchema).optional(),
});

export const shopifyRefundQuerySchema = z.object({
  refund: shopifyRefundSchema.nullable(),
});

export const shopifyCustomerJourneySummarySchema = z.object({
  customerOrderIndex: z.number().int().nullable().optional(),
  daysToConversion: z.number().int().nullable().optional(),
  ready: z.boolean(),
  firstVisit: z.object({ occurredAt: z.string().datetime(), landingPage: z.string().nullable().optional(),
    referrerUrl: z.string().nullable().optional(), utmParameters: z.object({ source: z.string().nullable().optional(),
      medium: z.string().nullable().optional(), campaign: z.string().nullable().optional(), content: z.string().nullable().optional(),
      term: z.string().nullable().optional() }).nullable().optional() }).nullable().optional(),
  lastVisit: z.object({ occurredAt: z.string().datetime(), landingPage: z.string().nullable().optional(),
    referrerUrl: z.string().nullable().optional(), utmParameters: z.object({ source: z.string().nullable().optional(),
      medium: z.string().nullable().optional(), campaign: z.string().nullable().optional(), content: z.string().nullable().optional(),
      term: z.string().nullable().optional() }).nullable().optional() }).nullable().optional(),
});

/** Status and tracking numbers only. z.object drops any other key. */
export const shopifyFulfillmentSchema = z.object({
  status: z.string().nullable().optional(),
  trackingInfo: z.array(z.object({ number: z.string().nullable().optional() })).default([]),
});

export const shopifyOrderHeaderSchema = z.object({
  checkoutToken: z.string().max(255).nullable().optional(),
  cartToken: z.string().max(1024).nullable().optional(),
  customAttributes: z.array(z.object({ key: z.string().max(255), value: z.string().max(2048) })).optional(),
  id: z.string().min(1),
  name: z.string().min(1),
  createdAt: z.string().datetime(),
  processedAt: z.string().datetime().nullable().optional(),
  updatedAt: z.string().datetime().nullable().optional(),
  cancelledAt: z.string().datetime().nullable().optional(),
  cancelReason: z.string().nullable().optional(),
  sourceName: z.string().nullable().optional(),
  /** Region only. z.object drops any other key, so a street address could not get through even if Shopify sent one. */
  shippingAddress: z
    .object({
      countryCode: z.string().max(8).nullable().optional(),
      province: z.string().max(120).nullable().optional(),
      provinceCode: z.string().max(16).nullable().optional(),
      city: z.string().max(120).nullable().optional(),
    })
    .nullable()
    .optional(),
  /** Id only. z.object drops any other key, so a name, email or phone could not get through even if Shopify sent one. */
  customer: z.object({ id: z.string().min(1).max(128) }).nullable().optional(),
  test: z.boolean(),
  currencyCode: z.string().min(1),
  presentmentCurrencyCode: z.string().min(1).nullable().optional(),
  taxesIncluded: z.boolean().nullable().optional(),
  displayFinancialStatus: z.string().nullable().optional(),
  displayFulfillmentStatus: z.string().nullable().optional(),
  /** Absent: not asked for, or not readable. The numbers already known then stay. */
  fulfillments: z.array(shopifyFulfillmentSchema).optional().catch(undefined),
  /** Every gateway used for the order, as Shopify names it. Names only: Shopify gives no split here. */
  paymentGatewayNames: z.array(z.string()).nullable().optional(),
  currentSubtotalLineItemsQuantity: z.number().int().nullable().optional(),
  currentSubtotalPriceSet: shopifyMoneyBagSchema,
  currentShippingPriceSet: shopifyMoneyBagSchema,
  currentTotalDiscountsSet: shopifyMoneyBagSchema,
  currentTotalTaxSet: shopifyMoneyBagSchema,
  currentTotalPriceSet: shopifyMoneyBagSchema,
  originalTotalPriceSet: shopifyMoneyBagSchema.optional(),
  edited: z.boolean().optional(),
  purchasingEntity: z.object({ __typename: z.string() }).nullable().optional(),
  discountCodes: z.array(z.string()).default([]),
  customerJourneySummary: shopifyCustomerJourneySummarySchema.nullable().optional(),
  refunds: z.array(shopifyRefundHeaderSchema).default([]),
});

export const shopifyOrderDetailsSchema = shopifyOrderHeaderSchema.extend({
  lineItems: shopifyOrderLineItemConnectionSchema,
  shippingLines: z.object({ nodes: z.array(shopifyShippingLineSchema), pageInfo: z.object({ hasNextPage: z.boolean() }) }).optional(),
});

export const shopifyUpdatedOrderConnectionSchema = z.object({
  nodes: z.array(
    z.object({
      id: z.string().min(1),
      updatedAt: z.string().datetime(),
    }),
  ),
  pageInfo: pageInfoSchema,
});

export const shopifyOrderTrackingConnectionSchema = z.object({
  nodes: z.array(z.object({ id: z.string().min(1), createdAt: z.string().datetime({ offset: true }), fulfillments: z.array(shopifyFulfillmentSchema) })),
  pageInfo: pageInfoSchema,
});

export const shopifyOrderBackfillParamsSchema = z.object({
  syncRunId: z.string().uuid(),
});

export type ShopifyFulfillment = z.infer<typeof shopifyFulfillmentSchema>;
export type ShopifyOrderHeader = z.infer<typeof shopifyOrderHeaderSchema>;
export type ShopifyOrderLineItem = z.infer<typeof shopifyOrderLineItemSchema>;
export type ShopifyBulkOrderLineItem = z.infer<typeof shopifyBulkOrderLineItemSchema>;
export type ShopifyShippingLine = z.infer<typeof shopifyShippingLineSchema>;
export type ShopifyRefundHeader = z.infer<typeof shopifyRefundHeaderSchema>;
export type ShopifyRefund = z.infer<typeof shopifyRefundSchema>;
export type ShopifyRefundTransaction = z.infer<typeof shopifyRefundTransactionSchema>;
export type ShopifyRefundLineItem = z.infer<typeof shopifyRefundLineItemSchema>;
