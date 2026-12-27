import { describe, expect, it, vi } from 'vitest';

import { McpToolExecutor } from '../../../../src/modules/mcp/tools/mcp-tools.js';
import { PROFIT_IS_ON_MONEY, overviewForAi } from '../../../../src/modules/mcp/tools/overview-profit.js';

const overview = () => ({ currency: 'EGP', metrics: { revenue: { value: 900 }, contributionAfterAds: { value: 400 } }, profitability: { current: { contributionAfterAds: 400 } } });

describe('the profit a connected AI is given', () => {
  it('is left alone for a store that counts a sale when it is placed', () => {
    const read = overview();
    expect(overviewForAi(read, 'ORDER_PLACED')).toBe(read);
  });
  it('is not the one of orders placed when sales count on delivery', () => {
    expect(overviewForAi(overview(), 'DELIVERED')).toEqual({ currency: 'EGP', metrics: { revenue: { value: 900 } }, profitability: { unavailable: PROFIT_IS_ON_MONEY } });
  });
  it('holds for the overview and for the snapshot', async () => {
    const reads = { overview: vi.fn(async () => overview()), snapshot: vi.fn(async () => ({ overview: overview() })) };
    const executor = new McpToolExecutor(reads as never, undefined, undefined, undefined, undefined, async () => 'DELIVERED');
    expect(await executor.call('s1', 'metrico_get_commerce', { surface: 'overview' })).toMatchObject({ profitability: { unavailable: PROFIT_IS_ON_MONEY } });
    const snapshot = await executor.call('s1', 'metrico_get_snapshot', { detail: 'full' });
    expect(JSON.stringify(snapshot)).not.toContain('contributionAfterAds');
  });
});
