import { z } from 'zod';

const shopifyWebhookIdSchema = z.union([z.string().min(1), z.number().int().nonnegative()]);

export const shopifyWebhookHeadersSchema = z.object({
  hmac: z.string().min(1),
  topic: z.string().min(1),
  shopDomain: z.string().min(1),
  webhookId: z.string().min(1),
  apiVersion: z.string().min(1).optional(),
  triggeredAt: z.string().datetime().optional(),
});

export const shopifyResourceWebhookSchema = z
  .object({
    id: shopifyWebhookIdSchema,
    admin_graphql_api_id: z.string().min(1).optional(),
  })
  .passthrough();

export const shopifyRefundWebhookSchema = z
  .object({
    id: shopifyWebhookIdSchema,
    admin_graphql_api_id: z.string().min(1).optional(),
    order_id: shopifyWebhookIdSchema,
  })
  .passthrough();

export const shopifyInventoryLevelWebhookSchema = z
  .object({
    inventory_item_id: shopifyWebhookIdSchema,
    location_id: shopifyWebhookIdSchema,
  })
  .passthrough();

export const shopifyBulkOperationWebhookSchema = z
  .object({
    id: shopifyWebhookIdSchema.optional(),
    admin_graphql_api_id: z.string().min(1).optional(),
    status: z.string().optional(),
    error_code: z.string().nullable().optional(),
  })
  .passthrough()
  .refine((value) => Boolean(value.admin_graphql_api_id ?? value.id), {
    message: 'Bulk operation webhook is missing its resource ID',
  });

/** `app_subscriptions/update`. Only used to find the store; the plan itself is re-read from Shopify. */
export const shopifyAppSubscriptionWebhookSchema = z
  .object({
    app_subscription: z
      .object({
        admin_graphql_api_id: z.string().min(1).optional(),
        status: z.string().optional(),
        admin_graphql_api_shop_id: z.string().min(1).optional(),
      })
      .passthrough(),
  })
  .passthrough();

export type ShopifyWebhookHeaders = z.infer<typeof shopifyWebhookHeadersSchema>;
