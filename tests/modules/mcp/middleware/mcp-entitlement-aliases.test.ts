import type { Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { billingService } from '../../../../src/modules/billing/index.js';
import { requireMcpToolEntitlement } from '../../../../src/modules/mcp/middleware/mcp-entitlement.middleware.js';

const run = async (name: string, args: Record<string, unknown>) => {
  const req = { body: { method: 'tools/call', params: { name, arguments: args } }, context: { storeId: 's1' } } as unknown as Request;
  const res = { locals: { billing: { entitlements: { maxAdChannels: null } } } } as unknown as Response;
  const next = vi.fn();
  await requireMcpToolEntitlement(req, res, next);
  return next;
};

describe('entitlement checks apply under the old stride_ names too', () => {
  beforeEach(() => vi.restoreAllMocks());

  it.each(['metrico_get_attribution', 'stride_get_attribution'])('%s checks advanced attribution for paths', async (name) => {
    const spy = vi.spyOn(billingService, 'requireEntitlement').mockResolvedValue(undefined as never);
    await run(name, { surface: 'paths' });
    expect(spy).toHaveBeenCalledWith('s1', 'ADVANCED_ATTRIBUTION');
  });

  it.each(['metrico_get_paid_media', 'stride_get_paid_media'])('%s checks the provider plan', async (name) => {
    const spy = vi.spyOn(billingService, 'requireAdProviderReadOnly').mockResolvedValue(undefined as never);
    await run(name, { provider: 'META', action: 'overview' });
    expect(spy).toHaveBeenCalledWith('s1', 'META');
  });
});
