import { env } from '../../../config/env.js';
import type { IntegrationService } from '../../integrations/index.js';
import type { ShopifyRequestContext } from '../shopify.types.js';
import type { ShopifyOrderService } from './shopify-order.service.js';

export const ORDER_HISTORY_RESOURCE = 'OrdersRefunds';
/** A backfill run started without the optional customer and address fields, after Shopify denied them. */
export const BASIC_BACKFILL_MODE = 'BACKFILL_BASIC';

/** Whether the export asks for fields Shopify only gives to apps with protected customer data approval. */
export const optionalOrderFieldsEnabled = () => env.SHOPIFY_ORDER_CUSTOMER_SYNC || env.SHOPIFY_ORDER_REGION_SYNC;

/**
 * The order-history export ended ACCESS_DENIED. When it asked for optional customer or address fields, start one more
 * export without them so orders and refunds still import. Returns the new run, or null when a retry cannot help
 * (the failed run was already the basic one, or no optional field was requested).
 */
export async function retryBackfillWithoutOptionalFields(
  deps: { integration: Pick<IntegrationService, 'startSyncRun' | 'attachProviderOperation' | 'failSyncRun'>; orders: Pick<ShopifyOrderService, 'startBulkBackfill'> },
  failed: { mode: string | null; errorCode: string | null },
  context: ShopifyRequestContext,
): Promise<{ syncRunId: string; operationId: string } | null> {
  if (failed.errorCode !== 'ACCESS_DENIED' || failed.mode === BASIC_BACKFILL_MODE || !optionalOrderFieldsEnabled()) return null;
  const run = await deps.integration.startSyncRun({
    provider: 'SHOPIFY',
    connectionId: context.connectionId,
    resourceType: ORDER_HISTORY_RESOURCE,
    mode: BASIC_BACKFILL_MODE,
    apiVersion: context.apiVersion,
  });
  try {
    const operation = await deps.orders.startBulkBackfill({ ...context, syncRunId: run.id }, { basic: true });
    await deps.integration.attachProviderOperation(run.id, operation.id);
    return { syncRunId: run.id, operationId: operation.id };
  } catch (error) {
    await deps.integration.failSyncRun(run.id, error).catch(() => undefined);
    return null;
  }
}
