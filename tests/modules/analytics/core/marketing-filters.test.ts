import type { Request, Response } from 'express';
import { afterEach, expect, it, vi } from 'vitest';
import { analyticsWorkspaceCachedReads } from '../../../../src/lib/store-decision-cache.js';
import { UnifiedAnalyticsController } from '../../../../src/modules/analytics/core/product-ads-analytics.controller.js';

afterEach(() => vi.restoreAllMocks());
it('keeps hierarchy, search and product-link filters distinct in cached reads', async () => {
  const run = vi.spyOn(analyticsWorkspaceCachedReads, 'run').mockImplementation(async (_key, loader) => loader());
  const entities = { list: vi.fn().mockResolvedValue({ items: [] }) };
  const controller = new UnifiedAnalyticsController({} as never, {} as never, entities as never);
  const res = { status: vi.fn(), json: vi.fn() } as unknown as Response;
  vi.mocked(res.status).mockReturnValue(res);
  const changes = [
    {},
    { campaignId: '11111111-1111-4111-8111-111111111111' },
    { groupId: '22222222-2222-4222-8222-222222222222' },
    { search: 'Snowboard' },
    { linkState: 'NEEDS_REVIEW' },
    { linkState: 'LINKED' },
  ];
  for (const query of changes) {
    await controller.ads({ context: { storeId: 'store' }, query: { provider: 'TIKTOK', ...query } } as unknown as Request, res);
  }
  expect(new Set(run.mock.calls.map(call => call[0])).size).toBe(changes.length);
  expect(entities.list).toHaveBeenCalledWith('store', 'AD', expect.objectContaining({ groupId: changes[2]!.groupId }));
  expect(entities.list).toHaveBeenCalledWith('store', 'AD', expect.objectContaining({ linkState: 'NEEDS_REVIEW' }));
});
