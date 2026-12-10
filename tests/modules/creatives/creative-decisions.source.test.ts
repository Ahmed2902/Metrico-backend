import { describe, expect, it, vi } from 'vitest';

import { createCreativeFindingSource } from '../../../src/modules/creatives/creative-decisions.source.js';
import { buildCreativeReads } from '../../../src/modules/creatives/creative-read-model.js';
import type { CreativeReadsResult } from '../../../src/modules/creatives/creative-reads.js';
import type { ProductStock } from '../../../src/modules/inventory/index.js';
import { creative, week } from './creative-fixtures.js';

const window = { currentStart: new Date('2026-12-02T00:00:00Z'), currentEnd: new Date('2026-12-08T23:59:59Z'), comparisonStart: new Date('2026-11-25T00:00:00Z'), comparisonEnd: new Date('2026-12-01T23:59:59Z') };
const loaded = (reads = buildCreativeReads([])): CreativeReadsResult => ({ reads, blocked: null, window: { ...window, from: '2026-11-11', to: '2026-12-08', timezone: 'UTC', weekStarts: [] } });
const now = new Date('2026-12-09T09:00:00Z');
const product = (over: Partial<ProductStock>) => ({ productId: 'p1', state: 'KNOWN', stockOutBeforeRestock: false, atRisk: false, ...over }) as ProductStock;

/** A creative that beats its own earlier weeks at every step, with plenty of credited orders. */
const winner = () => creative({ creativeId: 'w', creditedOrders: 14, weeks: [week(), week(), week(), week({ linkClicks: 260, clicks: 300, video: { hookViews: 4_200, holdViews: 2_100 } })] });
/** A second creative on another product taking most of the spend, so the winner is not also a concentration. */
const filler = () => creative({ creativeId: 'f', productId: 'p2', weeks: [week(), week(), week(), week({ spend: 200 })] });
const stockOf = (p: ProductStock) => ({ read: vi.fn().mockResolvedValue({ products: new Map([['p1', p]]) }) }) as never;

describe('creative finding source', () => {
  it('raises nothing when there are no creatives, and does not read stock', async () => {
    const stock = { read: vi.fn() };
    const source = createCreativeFindingSource({ load: async () => loaded(), stock: stock as never });
    expect(await source('store', now)).toEqual([]);
    expect(stock.read).not.toHaveBeenCalled();
  });

  it('scales a winner whose product has stock to fill the orders', async () => {
    const source = createCreativeFindingSource({ load: async () => loaded(buildCreativeReads([winner(), filler()])), stock: stockOf(product({})) });
    expect((await source('store', now)).map((d) => d.ruleId)).toEqual(['creative_winner_scale']);
  });

  it('never scales a winner whose product runs out before a reorder could arrive', async () => {
    const source = createCreativeFindingSource({ load: async () => loaded(buildCreativeReads([winner(), filler()])), stock: stockOf(product({ stockOutBeforeRestock: true })) });
    expect(await source('store', now)).toEqual([]);
  });

  it('scales a winner with unknown stock, but says the stock is not known', async () => {
    const source = createCreativeFindingSource({ load: async () => loaded(buildCreativeReads([winner(), filler()])), stock: stockOf(product({ state: 'UNKNOWN' })) });
    const [draft] = await source('store', now);
    expect(draft?.ruleId).toBe('creative_winner_scale');
    expect(draft?.limitations.map((l) => l.code)).toContain('STOCK_UNKNOWN');
  });

  it('lets a failed read throw, so the last good findings stay in place', async () => {
    const source = createCreativeFindingSource({ load: async () => { throw new Error('db down'); } });
    await expect(source('store', now)).rejects.toThrow('db down');
  });
});
