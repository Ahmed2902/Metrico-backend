import { readStoreDataRevision } from '../../../lib/source-data-revision.js';
import { AppError } from '../../../errors/app-error.js';
import { logger } from '../../../lib/logger.js';
import { z } from 'zod';
import { invalidateStoreDecisionCaches } from '../../../lib/store-decision-cache.js';
import type { IntegrationService } from '../../integrations/index.js';
import { budgetPauseResumeAt } from '../../usage-budget/index.js';
import { toErrorMessage } from '../../integrations/index.js';
import type { ShopifyCatalogService } from '../catalog/shopify-catalog.service.js';
import type { ShopifyInventoryService } from '../inventory/shopify-inventory.service.js';
import type { ShopifyOrderService } from '../order/shopify-order.service.js';
import { isShopifyComplianceTopic } from '../privacy/shopify-privacy.schema.js';
import { ShopifyPrivacyService } from '../privacy/shopify-privacy.service.js';
import type { ShopifyAuthService } from '../shared/shopify-auth.service.js';
import { retryBackfillWithoutOptionalFields } from '../order/shopify-order-backfill-retry.js';
import type { ShopifyRequestContext, ShopifySyncContext } from '../shopify.types.js';
import { normalizeShopDomain } from '../shopify.utils.js';
import { auditService } from '../../audit/index.js';
import { billingService, type BillingService } from '../../billing/index.js';
import type { ShopifyWebhookRepository } from './shopify-webhook.repository.js';
import {
  shopifyAppSubscriptionWebhookSchema,
  shopifyBulkOperationWebhookSchema,
  shopifyInventoryLevelWebhookSchema,
  shopifyRefundWebhookSchema,
  shopifyResourceWebhookSchema,
  shopifyWebhookHeadersSchema,
} from './shopify-webhook.schema.js';
import {
  parseShopifyWebhookJson,
  shopifyGid,
  verifyShopifyWebhookHmac,
} from './shopify-webhook.utils.js';

const STALE_PROCESSING_MS = 15 * 60_000;

export class ShopifyWebhookService {
  constructor(
    private readonly repository: ShopifyWebhookRepository,
    private readonly integrationService: IntegrationService,
    private readonly authService: ShopifyAuthService,
    private readonly catalogService: ShopifyCatalogService,
    private readonly inventoryService: ShopifyInventoryService,
    private readonly orderService: ShopifyOrderService,
    private readonly privacyService: ShopifyPrivacyService = new ShopifyPrivacyService(),
    private readonly billing: Pick<BillingService, 'refreshFromShopify'> = billingService,
  ) {}

  async receive(
    headersInput: {
      hmac?: string;
      topic?: string;
      shopDomain?: string;
      webhookId?: string;
      apiVersion?: string;
      triggeredAt?: string;
    },
    rawBody: Buffer | undefined,
  ) {
    if (!rawBody) {
      throw new AppError(
        'Shopify webhook raw body is unavailable',
        400,
        'INVALID_SHOPIFY_WEBHOOK_BODY',
      );
    }

    const headers = shopifyWebhookHeadersSchema.parse(headersInput);
    verifyShopifyWebhookHmac(rawBody, headers.hmac);
    const shopDomain = normalizeShopDomain(headers.shopDomain);
    const topic = headers.topic.toLowerCase();
    const parsedPayload = parseShopifyWebhookJson(rawBody);
    // Compliance webhooks can contain customer email/phone. Validate the exact Shopify body, then
    // remove those fields before the durable inbox sees the payload.
    const payload = this.privacyService.sanitizeForInbox(topic, parsedPayload);
    const connection = await this.repository.findConnectionByShopDomain(shopDomain);
    const result = await this.repository.createDelivery({
      externalDeliveryId: headers.webhookId,
      shopifyConnectionId: connection?.id ?? null,
      topic,
      apiVersion: headers.apiVersion ?? connection?.apiVersion ?? null,
      triggeredAt: headers.triggeredAt ? new Date(headers.triggeredAt) : null,
      payload,
    });

    return {
      deliveryId: result.delivery.id,
      duplicate: result.duplicate,
      queued: !result.duplicate,
    };
  }

  async processDueDeliveries(limit = 20): Promise<{ claimed: number; processed: number }> {
    const now = new Date();
    const staleBefore = new Date(now.getTime() - STALE_PROCESSING_MS);
    const ids = await this.repository.listDueDeliveryIds(limit, now, staleBefore);
    let claimed = 0;
    let processed = 0;

    for (const id of ids) {
      if (!(await this.repository.tryClaim(id, new Date(), staleBefore))) continue;
      claimed += 1;

      try {
        await this.processClaimedDelivery(id);
        processed += 1;
      } catch (error) {
        const delivery = await this.repository.getDelivery(id);
        const resumeAt = budgetPauseResumeAt(error);
        if (resumeAt) {
          await this.repository.deferForBudget(id, resumeAt, delivery?.attempts ?? 1, toErrorMessage(error));
        } else {
          await this.repository.markFailed(id, delivery?.attempts ?? 1, toErrorMessage(error));
        }
      }
    }

    return { claimed, processed };
  }

  private async processClaimedDelivery(deliveryId: string): Promise<void> {
    const delivery = await this.repository.getDelivery(deliveryId);
    if (!delivery) return;

    const connection = delivery.shopifyConnectionId
      ? await this.repository.findConnectionById(delivery.shopifyConnectionId)
      : null;
    const storeId = connection?.store.id ?? null;

    if (isShopifyComplianceTopic(delivery.topic)) {
      await this.privacyService.process(
        delivery.id,
        delivery.topic,
        delivery.payload,
        connection?.store ?? null,
      );
      await this.repository.markProcessed(delivery.id);
      if (storeId && delivery.topic !== 'customers/data_request') {
        await invalidateStoreDecisionCaches(storeId);
      }
      return;
    }

    if (!delivery.shopifyConnectionId) {
      await this.repository.markIgnored(delivery.id, 'Shopify connection was not found');
      return;
    }

    if (!connection) {
      await this.repository.markIgnored(delivery.id, 'Shopify connection no longer exists');
      return;
    }

    if (delivery.topic === 'app/uninstalled') {
      const payload = shopifyResourceWebhookSchema.parse(delivery.payload);
      if (shopifyGid('Shop', payload.id) !== connection.store.shopifyShopId) {
        throw new AppError('Uninstall webhook shop identity does not match its delivery.',
          401, 'SHOPIFY_WEBHOOK_SHOP_MISMATCH');
      }
      const revoked = await this.repository.markConnectionUninstalled(connection.id, delivery.triggeredAt ?? delivery.receivedAt);
      if (revoked === false) {
        await this.repository.markIgnored(delivery.id, 'Uninstall predates the current installation');
        return;
      }
      await this.repository.markProcessed(delivery.id);
      await invalidateStoreDecisionCaches(connection.store.id);
      await auditService.recordQuietly({
        storeId: connection.store.id,
        action: 'connection.uninstalled',
        summary: 'The Shopify app was uninstalled',
        targetType: 'provider',
        targetId: 'shopify',
        idempotencyKey: `uninstalled:${delivery.id}`,
      });
      return;
    }

    if (connection.status !== 'ACTIVE') {
      await this.repository.markIgnored(
        delivery.id,
        `Shopify connection is ${connection.status.toLowerCase()}`,
      );
      return;
    }

    if (delivery.topic === 'app_subscriptions/update') {
      const { app_subscription: subscription } = shopifyAppSubscriptionWebhookSchema.parse(delivery.payload);
      if (
        subscription.admin_graphql_api_shop_id &&
        subscription.admin_graphql_api_shop_id !== connection.store.shopifyShopId
      ) {
        throw new AppError('Subscription webhook shop identity does not match its delivery.',
          401, 'SHOPIFY_WEBHOOK_SHOP_MISMATCH');
      }
      // The payload only says that something changed. The plan and its price are read again from
      // Shopify's Partner API, the same verified path every billing check uses.
      try {
        await this.billing.refreshFromShopify(connection.store.id);
      } catch (error) {
        const invalidContract =
          error instanceof AppError &&
          (error.code === 'SHOPIFY_PLAN_CONFIGURATION_MISMATCH' || error.code === 'SHOPIFY_PLAN_UNRECOGNIZED');
        // An invalid contract has already revoked access and retrying cannot change the answer.
        // Anything else (Partner API outage) is retried with the delivery's normal backoff.
        if (!invalidContract) throw error;
        logger.warn({ storeId: connection.store.id, code: error.code }, 'Shopify subscription webhook found an invalid contract');
      }
      await this.repository.markProcessed(delivery.id);
      return;
    }

    if (delivery.topic === 'app/scopes_update') {
      const payload = z.object({ current: z.array(z.string().min(1)) }).parse(delivery.payload);
      const updated = await this.repository.updateConnectionScopes(
        connection.id, payload.current, delivery.triggeredAt ?? delivery.receivedAt,
      );
      if (!updated) {
        await this.repository.markIgnored(delivery.id, 'Scope update predates the current installation');
        return;
      }
      await this.repository.markProcessed(delivery.id);
      await invalidateStoreDecisionCaches(connection.store.id);
      return;
    }

    const accessToken = await this.authService.resolveAccessToken(
      connection.store.myshopifyDomain,
      connection,
    );
    const context: ShopifyRequestContext = {
      storeId: connection.store.id,
      shop: connection.store.myshopifyDomain,
      accessToken,
      connectionId: connection.id,
      apiVersion: connection.apiVersion,
    };

    const previousRevision = await readStoreDataRevision(context.storeId);
    const handled = await this.dispatch(delivery.id, delivery.topic, delivery.payload, context);
    if (handled) {
      await this.repository.markProcessed(delivery.id);
      // A normal webhook mutates commerce/inventory/catalog facts directly. Bulk completion is the
      // exception: completeSyncRun already advances the Store generation after the backfill commit,
      // so avoid paying for a second pair of Redis generation bumps here.
      if (delivery.topic !== 'bulk_operations/finish' && await readStoreDataRevision(context.storeId) !== previousRevision) {
        if (delivery.topic.startsWith('products/')) {
          const resource = shopifyResourceWebhookSchema.parse(delivery.payload);
          await this.catalogService.invalidatePixelResolution(context.storeId, shopifyGid('Product', resource.admin_graphql_api_id ?? resource.id));
        }
        await invalidateStoreDecisionCaches(context.storeId);
      }
    } else {
      await this.repository.markIgnored(delivery.id, `Unsupported Shopify topic ${delivery.topic}`);
    }
  }

  private async dispatch(
    deliveryId: string,
    topic: string,
    payload: unknown,
    context: ShopifyRequestContext,
  ): Promise<boolean> {
    switch (topic) {
      case 'products/create':
      case 'products/update': {
        const resource = shopifyResourceWebhookSchema.parse(payload);
        const productId = shopifyGid('Product', resource.admin_graphql_api_id ?? resource.id);
        const reconciled = await this.catalogService.reconcileProduct(context, productId);
        if (!reconciled.found) {
          await this.repository.markProductDeleted(context.storeId, productId);
        } else {
          await this.repository.markMissingProductVariantsDeleted(
            context.storeId,
            productId,
            reconciled.variantIds,
          );
        }
        return true;
      }

      case 'products/delete': {
        const resource = shopifyResourceWebhookSchema.parse(payload);
        const productId = shopifyGid('Product', resource.admin_graphql_api_id ?? resource.id);
        await this.repository.markProductDeleted(context.storeId, productId);
        return true;
      }

      case 'locations/create':
      case 'locations/update':
      case 'locations/activate':
      case 'locations/deactivate': {
        const resource = shopifyResourceWebhookSchema.parse(payload);
        const locationId = shopifyGid('Location', resource.admin_graphql_api_id ?? resource.id);
        const reconciled = await this.inventoryService.reconcileLocation(context, locationId);
        if (!reconciled.found) {
          await this.repository.markLocationDeleted(context.storeId, locationId);
        }
        return true;
      }

      case 'locations/delete': {
        const resource = shopifyResourceWebhookSchema.parse(payload);
        const locationId = shopifyGid('Location', resource.admin_graphql_api_id ?? resource.id);
        await this.repository.markLocationDeleted(context.storeId, locationId);
        return true;
      }

      case 'inventory_levels/connect':
      case 'inventory_levels/update': {
        const inventory = shopifyInventoryLevelWebhookSchema.parse(payload);
        const inventoryItemId = shopifyGid('InventoryItem', inventory.inventory_item_id);
        const locationId = shopifyGid('Location', inventory.location_id);
        const reconciled = await this.inventoryService.reconcileInventoryLevel(
          context,
          inventoryItemId,
          locationId,
        );
        if (!reconciled.found) {
          await this.repository.deleteInventoryLevel(
            context.storeId,
            inventoryItemId,
            locationId,
          );
        }
        return true;
      }

      case 'inventory_levels/disconnect': {
        const inventory = shopifyInventoryLevelWebhookSchema.parse(payload);
        await this.repository.deleteInventoryLevel(
          context.storeId,
          shopifyGid('InventoryItem', inventory.inventory_item_id),
          shopifyGid('Location', inventory.location_id),
        );
        return true;
      }

      case 'orders/create':
      case 'orders/updated': {
        const resource = shopifyResourceWebhookSchema.parse(payload);
        const orderId = shopifyGid('Order', resource.admin_graphql_api_id ?? resource.id);
        const reconciled = await this.orderService.reconcileOrder(context, orderId);
        if (!reconciled.found) {
          await this.repository.deleteOrder(context.storeId, orderId);
        }
        return true;
      }

      case 'refunds/create': {
        const refund = shopifyRefundWebhookSchema.parse(payload);
        const orderId = shopifyGid('Order', refund.order_id);
        const reconciled = await this.orderService.reconcileOrder(context, orderId);
        if (!reconciled.found) {
          throw new AppError(
            'Shopify refund webhook references an order that could not be loaded',
            502,
            'SHOPIFY_ORDER_INCONSISTENT',
          );
        }
        return true;
      }

      case 'orders/delete': {
        const resource = shopifyResourceWebhookSchema.parse(payload);
        const orderId = shopifyGid('Order', resource.admin_graphql_api_id ?? resource.id);
        await this.repository.deleteOrder(context.storeId, orderId);
        return true;
      }

      case 'bulk_operations/finish':
        await this.finishOrderHistoryBackfill(deliveryId, payload, context);
        return true;

      default:
        return false;
    }
  }

  private async finishOrderHistoryBackfill(
    deliveryId: string,
    payload: unknown,
    context: ShopifyRequestContext,
  ): Promise<void> {
    const operation = shopifyBulkOperationWebhookSchema.parse(payload);
    const operationId = shopifyGid(
      'BulkOperation',
      operation.admin_graphql_api_id ?? operation.id!,
    );
    const syncRun = await this.repository.findOrderBackfillByOperation(
      context.connectionId,
      operationId,
    );
    if (!syncRun || syncRun.status !== 'RUNNING') return;

    const syncContext: ShopifySyncContext = { ...context, syncRunId: syncRun.id };
    const inspection = await this.orderService.inspectBulkBackfill(syncContext, operationId);
    if (inspection.state === 'RUNNING') {
      throw new AppError(
        'Shopify bulk operation finish webhook arrived before final status was readable',
        503,
        'SHOPIFY_BULK_NOT_READY',
      );
    }

    if (inspection.state === 'FAILED') {
      const error = new AppError(
        inspection.errorCode
          ? `Shopify bulk order backfill failed: ${inspection.errorCode}`
          : `Shopify bulk order backfill ended with ${inspection.providerStatus}`,
        502,
        'SHOPIFY_BULK_FAILED',
      );
      await this.integrationService.failSyncRun(syncRun.id, error);
      // Shopify denied the optional customer or address fields: import the orders without them rather than not at all.
      await retryBackfillWithoutOptionalFields(
        { integration: this.integrationService, orders: this.orderService },
        { mode: syncRun.mode, errorCode: inspection.errorCode },
        context,
      );
      return;
    }

    await this.integrationService.completeSyncRun(syncRun.id, {
      recordsRead: inspection.recordsRead,
      recordsWritten: inspection.recordsWritten,
    });
    await this.integrationService.recordExternalPayload({
      provider: 'SHOPIFY',
      resourceType: 'OrderHistoryBulkCompletion',
      externalId: operationId,
      apiVersion: context.apiVersion,
      payload: {
        providerStatus: inspection.providerStatus,
        breakdown: inspection.breakdown,
      },
      syncRunId: syncRun.id,
      webhookDeliveryId: deliveryId,
    });
  }
}

