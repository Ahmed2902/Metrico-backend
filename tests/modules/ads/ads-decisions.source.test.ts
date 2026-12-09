import { describe, expect, it, vi } from 'vitest';
import { createAdsDecisionFindingSource } from '../../../src/modules/ads/ads-decisions.source.js';
import type { BreakEven } from '../../../src/modules/business-performance/index.js';

const be: BreakEven = { roas: 2, cpa: 20, marginRatio: 0.5, state: 'KNOWN', coveredSpendShare: 1, neverBreaksEven: false, productsUsed: 1, missing: [], basis: 'test' };
const metrics = (spend: number) => ({ evidenceAvailable: true, sourceRows: 7, spend, impressions: 40_000, clicks: 800, ctr: 0.02, cpc: 1, cpm: 1, providerConversions: 30, providerConversionValue: 9000, providerRoas: 1.6, costPerConversion: 20 });
const attributed = (roas: number) => ({ state: 'KNOWN' as const, orders: 30, roas, orderValueRoas: roas * 1.2, providerRoas: 1.6, roasGap: 0.1, note: '' });

describe('createAdsDecisionFindingSource', () => {
  it('reads two weeks, asks break-even for each and returns a cut for a losing campaign', async () => {
    const list = vi.fn().mockResolvedValue({
      window: { current: { from: '2026-12-02', to: '2026-12-08' }, comparison: { from: '2026-11-25', to: '2026-12-01' }, days: 7 },
      pagination: { total: 1 },
      items: [{
        entity: { id: 'c1', providerEntityId: 'p1', name: 'Spring', account: { provider: 'META' }, metadata: { budgetAmount: 1000, budgetMode: 'DAILY', updatedAtProvider: '2026-11-20T00:00:00Z' } },
        currency: 'EGP', current: metrics(7000), comparison: metrics(7000),
      }],
    });
    const forEntities = vi.fn().mockResolvedValue(new Map([['c1', { breakEven: be, attributed: attributed(1.2), roasVsBreakEven: -0.4 }]]));
    const source = createAdsDecisionFindingSource({
      entities: { list } as never,
      breakEven: { forEntities } as never,
      stores: { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }) } as never,
    });
    const drafts = await source('store-1', new Date('2026-12-09T09:00:00Z'));
    expect(drafts.map((d) => d.ruleId)).toEqual(['ads_below_break_even']);
    expect(forEntities).toHaveBeenCalledTimes(2);
    expect(list.mock.calls[0]![3]).toEqual(new Date('2026-12-08T09:00:00Z'));
  });

  it('returns nothing when the store has no campaigns', async () => {
    const source = createAdsDecisionFindingSource({
      entities: { list: async () => ({ window: { current: { from: 'a', to: 'b' }, comparison: { from: 'c', to: 'd' }, days: 7 }, pagination: { total: 0 }, items: [] }) } as never,
      breakEven: { forEntities: async () => new Map() } as never,
      stores: { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }) } as never,
    });
    expect(await source('store-1', new Date())).toEqual([]);
  });
});
