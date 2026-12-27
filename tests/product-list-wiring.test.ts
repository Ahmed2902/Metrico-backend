import { expect, it, vi } from 'vitest';

it('the worker reads the Products list as the API does: with break-even, stock and the courier behind it', async () => {
  const { productLeaderboardService } = await import('../src/modules/analytics/index.js');
  const { unifiedProductAdsService } = await import('../src/modules/intelligence/index.js');
  const { returnsService } = await import('../src/modules/costs/index.js');
  const spies = [vi.spyOn(productLeaderboardService, 'useEnrichment'), vi.spyOn(unifiedProductAdsService, 'useCourierSales'), vi.spyOn(returnsService, 'useCourierSales')];
  // The module the worker registers its findings with (src/workers.ts).
  await import('../src/finding-sources.js');
  for (const spy of spies) expect(spy).toHaveBeenCalledOnce();
  expect(spies[0]!.mock.calls[0]![0]).toHaveProperty('courierSales', expect.any(Function));
}, 60_000);
