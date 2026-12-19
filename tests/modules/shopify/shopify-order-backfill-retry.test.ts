import { afterEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../../src/config/env.js';
import { BASIC_BACKFILL_MODE, NO_ADDRESS_BACKFILL_MODE, retryBackfillWithoutOptionalFields } from '../../../src/modules/shopify/order/shopify-order-backfill-retry.js';

const context = { storeId: 's', shop: 'x.myshopify.com', accessToken: 't', connectionId: 'c', apiVersion: '2026-07' };

function deps() {
  const integration = {
    startSyncRun: vi.fn().mockResolvedValue({ id: 'run-2' }),
    attachProviderOperation: vi.fn().mockResolvedValue(undefined),
    failSyncRun: vi.fn().mockResolvedValue(undefined),
  };
  const orders = { startBulkBackfill: vi.fn().mockResolvedValue({ id: 'gid://shopify/BulkOperation/2' }) };
  return { integration, orders };
}

describe('order backfill retry when Shopify denies optional fields', () => {
  const original = { customer: env.SHOPIFY_ORDER_CUSTOMER_SYNC, region: env.SHOPIFY_ORDER_REGION_SYNC };
  afterEach(() => {
    env.SHOPIFY_ORDER_CUSTOMER_SYNC = original.customer;
    env.SHOPIFY_ORDER_REGION_SYNC = original.region;
  });

  it('starts one basic export after ACCESS_DENIED when customer fields were requested', async () => {
    env.SHOPIFY_ORDER_CUSTOMER_SYNC = true;
    env.SHOPIFY_ORDER_REGION_SYNC = false;
    const d = deps();
    const result = await retryBackfillWithoutOptionalFields(d as never, { mode: 'BACKFILL', errorCode: 'ACCESS_DENIED' }, context);
    expect(result).toEqual({ syncRunId: 'run-2', operationId: 'gid://shopify/BulkOperation/2' });
    expect(d.integration.startSyncRun).toHaveBeenCalledWith(expect.objectContaining({ mode: BASIC_BACKFILL_MODE }));
    expect(d.orders.startBulkBackfill).toHaveBeenCalledWith(expect.objectContaining({ syncRunId: 'run-2' }), { basic: true });
  });

  it('keeps customer fields and drops only addresses first, then falls back to basic', async () => {
    env.SHOPIFY_ORDER_CUSTOMER_SYNC = true;
    env.SHOPIFY_ORDER_REGION_SYNC = true;
    const d = deps();
    await retryBackfillWithoutOptionalFields(d as never, { mode: 'BACKFILL', errorCode: 'ACCESS_DENIED' }, context);
    expect(d.integration.startSyncRun).toHaveBeenLastCalledWith(expect.objectContaining({ mode: NO_ADDRESS_BACKFILL_MODE }));
    expect(d.orders.startBulkBackfill).toHaveBeenLastCalledWith(expect.anything(), { withoutAddress: true });
    await retryBackfillWithoutOptionalFields(d as never, { mode: NO_ADDRESS_BACKFILL_MODE, errorCode: 'ACCESS_DENIED' }, context);
    expect(d.integration.startSyncRun).toHaveBeenLastCalledWith(expect.objectContaining({ mode: BASIC_BACKFILL_MODE }));
    expect(d.orders.startBulkBackfill).toHaveBeenLastCalledWith(expect.anything(), { basic: true });
  });

  it('does not retry the basic export, other errors, or when no optional field was requested', async () => {
    const d = deps();
    env.SHOPIFY_ORDER_CUSTOMER_SYNC = true;
    expect(await retryBackfillWithoutOptionalFields(d as never, { mode: BASIC_BACKFILL_MODE, errorCode: 'ACCESS_DENIED' }, context)).toBeNull();
    expect(await retryBackfillWithoutOptionalFields(d as never, { mode: 'BACKFILL', errorCode: 'TIMEOUT' }, context)).toBeNull();
    env.SHOPIFY_ORDER_CUSTOMER_SYNC = false;
    env.SHOPIFY_ORDER_REGION_SYNC = false;
    expect(await retryBackfillWithoutOptionalFields(d as never, { mode: 'BACKFILL', errorCode: 'ACCESS_DENIED' }, context)).toBeNull();
    expect(d.integration.startSyncRun).not.toHaveBeenCalled();
  });
});
