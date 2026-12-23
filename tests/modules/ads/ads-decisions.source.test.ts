import { describe, expect, it, vi } from 'vitest';
import { createAdsDecisionFindingSource } from '../../../src/modules/ads/ads-decisions.source.js';
import type { AdviceTrust } from '../../../src/modules/ads/advice-trust.js';
import { NO_LIMITS, type BreakEven } from '../../../src/modules/business-performance/index.js';

const be: BreakEven = { roas: 2, cpa: 20, marginRatio: 0.5, state: 'KNOWN', coveredSpendShare: 1, neverBreaksEven: false, productsUsed: 1, missing: [], basis: 'test' };
const metrics = (spend: number) => ({ evidenceAvailable: true, sourceRows: 7, spend, impressions: 40_000, clicks: 800, ctr: 0.02, cpc: 1, cpm: 1, providerConversions: 30, providerConversionValue: 9000, providerRoas: 1.6, costPerConversion: 20 });
const attributed = (roas: number) => ({ state: 'KNOWN' as const, orders: 30, roas, orderValueRoas: roas * 1.2, providerRoas: 1.6, roasGap: 0.1, note: '' });

const noLimits = { limits: async () => NO_LIMITS } as never;
const trusted = { forStore: async () => new Map() } as never;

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
      guardrails: noLimits,
      entities: { list } as never,
      breakEven: { forEntities } as never,
      stores: { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }) } as never,
      trust: trusted,
    });
    const drafts = await source('store-1', new Date('2026-12-09T09:00:00Z'));
    expect(drafts.map((d) => d.ruleId)).toEqual(['ads_below_break_even']);
    expect(forEntities).toHaveBeenCalledTimes(2);
    expect(list.mock.calls[0]![3]).toEqual(new Date('2026-12-08T09:00:00Z'));
  });

  it('returns nothing when the store has no campaigns', async () => {
    const source = createAdsDecisionFindingSource({
      guardrails: noLimits,
      entities: { list: async () => ({ window: { current: { from: 'a', to: 'b' }, comparison: { from: 'c', to: 'd' }, days: 7 }, pagination: { total: 0 }, items: [] }) } as never,
      breakEven: { forEntities: async () => new Map() } as never,
      stores: { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }) } as never,
      trust: trusted,
    });
    expect(await source('store-1', new Date())).toEqual([]);
  });

  describe('tracking gate (AHM-255)', () => {
    const campaign = (id: string, provider: 'META' | 'TIKTOK', spend: number) => ({
      entity: { id, providerEntityId: `p-${id}`, name: `Campaign ${id}`, account: { provider }, metadata: { budgetAmount: 1000, budgetMode: 'DAILY', updatedAtProvider: '2026-11-20T00:00:00Z' } },
      currency: 'EGP', current: metrics(spend), comparison: metrics(spend),
    });
    const build = (items: ReturnType<typeof campaign>[], trust: Record<string, Partial<AdviceTrust> & { level: AdviceTrust['level'] }>) => {
      const results = new Map(items.map((i) => [i.entity.id, { breakEven: be, attributed: attributed(1.2), roasVsBreakEven: -0.4 }]));
      return createAdsDecisionFindingSource({
        guardrails: noLimits,
        entities: { list: async () => ({ window: { current: { from: '2026-12-02', to: '2026-12-08' }, comparison: { from: '2026-11-25', to: '2026-12-01' }, days: 7 }, pagination: { total: items.length }, items }) } as never,
        breakEven: { forEntities: async () => results } as never,
        stores: { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }) } as never,
        trust: { forStore: async () => new Map(Object.entries(trust).map(([provider, t]) => [provider, { provider, label: provider === 'META' ? 'Meta' : 'TikTok', deliveryKnown: true, seenShare: 0.41, ordersCompared: 120, acceptedOrders: 49, reasons: [{ code: 'DELIVERY_GAP', level: t.level === 'UNTRUSTED' ? 'UNTRUSTED' : 'DEGRADED', message: `${provider} saw 41% of your orders. Fix event delivery before changing budgets.` }], ...t }])) } as never,
      });
    };
    const now = new Date('2026-12-09T09:00:00Z');

    it('replaces the cut for an untrusted platform with one tracking decision, and leaves other platforms alone', async () => {
      const source = build([campaign('m1', 'META', 7000), campaign('m2', 'META', 7000), campaign('t1', 'TIKTOK', 7000)], { META: { level: 'UNTRUSTED' }, TIKTOK: { level: 'TRUSTED', reasons: [] } });
      const drafts = await source('store-1', now);
      const cuts = drafts.filter((d) => d.decision?.action === 'CUT');
      expect(cuts.map((d) => d.entityId)).toEqual(['t1']);
      const gate = drafts.filter((d) => d.ruleId === 'ads_tracking_untrusted');
      expect(gate).toHaveLength(1);
      expect(gate[0]).toMatchObject({ entityName: 'Meta', decision: { action: 'FIX_TRACKING', target: { type: 'AD_ACCOUNT', id: 'META' } }, evidence: { heldDecisions: 2, shopifyOrders: 120, accepted: 49, gapRate: 0.59 } });
      expect(gate[0]!.title).toContain('Fix tracking for Meta');
      expect(gate[0]!.summary).toContain('saw 41% of your orders');
      expect(gate[0]!.summary).toContain('holding back 2 cut or scale decisions');
    });

    it('still raises the tracking decision when nothing would have fired, so the problem is not hidden', async () => {
      const source = build([campaign('m1', 'META', 7000)], { META: { level: 'UNTRUSTED' } });
      // Spend of 7000 with break-even 2 and credited 1.2 would cut; make it a campaign that spends but is fine.
      const fine = createAdsDecisionFindingSource({
        guardrails: noLimits,
        entities: { list: async () => ({ window: { current: { from: '2026-12-02', to: '2026-12-08' }, comparison: { from: '2026-11-25', to: '2026-12-01' }, days: 7 }, pagination: { total: 1 }, items: [campaign('m1', 'META', 7000)] }) } as never,
        breakEven: { forEntities: async () => new Map([['m1', { breakEven: be, attributed: attributed(2.0), roasVsBreakEven: 0 }]]) } as never,
        stores: { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }) } as never,
        trust: { forStore: async () => new Map([['META', { provider: 'META', label: 'Meta', level: 'UNTRUSTED', deliveryKnown: true, seenShare: 0.4, ordersCompared: 100, acceptedOrders: 40, reasons: [{ code: 'DELIVERY_GAP', level: 'UNTRUSTED', message: 'Meta saw 40% of your orders.' }] }]]) } as never,
      });
      const drafts = await fine('store-1', now);
      expect(drafts.map((d) => d.ruleId)).toEqual(['ads_tracking_untrusted']);
      expect(drafts[0]!.summary).toContain('will not suggest cuts or budget raises');
      expect((await source('store-1', now)).some((d) => d.ruleId === 'ads_tracking_untrusted')).toBe(true);
    });

    it('does not raise a tracking decision for a platform with no spend', async () => {
      const source = build([campaign('t1', 'TIKTOK', 0)], { META: { level: 'UNTRUSTED' }, TIKTOK: { level: 'TRUSTED', reasons: [] } });
      expect((await source('store-1', now)).filter((d) => d.ruleId === 'ads_tracking_untrusted')).toEqual([]);
    });

    it('keeps the decision on degraded tracking, with lower confidence and a limitation', async () => {
      const normal = (await build([campaign('m1', 'META', 7000)], { META: { level: 'TRUSTED', reasons: [] } })('store-1', now))[0]!;
      const degraded = (await build([campaign('m1', 'META', 7000)], { META: { level: 'DEGRADED' } })('store-1', now))[0]!;
      expect(degraded.decision?.action).toBe('CUT');
      expect(degraded.confidenceScore).toBeLessThan(normal.confidenceScore);
      expect(degraded.limitations.map((l) => l.code)).toContain('TRACKING_DEGRADED');
      expect(normal.limitations.map((l) => l.code)).not.toContain('TRACKING_DEGRADED');
    });

    it('keeps a fill-in-costs decision on an untrusted platform: it is not a budget change', async () => {
      const unknownBe: BreakEven = { ...be, roas: null, cpa: null, marginRatio: null, state: 'UNKNOWN', coveredSpendShare: null, missing: [{ code: 'PRODUCT_COST_MISSING', message: 'No product cost for Shirt.' }] };
      const source = createAdsDecisionFindingSource({
        guardrails: noLimits,
        entities: { list: async () => ({ window: { current: { from: '2026-12-02', to: '2026-12-08' }, comparison: { from: '2026-11-25', to: '2026-12-01' }, days: 7 }, pagination: { total: 1 }, items: [campaign('m1', 'META', 7000)] }) } as never,
        breakEven: { forEntities: async () => new Map([['m1', { breakEven: unknownBe, attributed: attributed(1.2), roasVsBreakEven: null }]]) } as never,
        stores: { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }) } as never,
        trust: { forStore: async () => new Map([['META', { provider: 'META', label: 'Meta', level: 'UNTRUSTED', deliveryKnown: true, seenShare: 0.4, ordersCompared: 100, acceptedOrders: 40, reasons: [{ code: 'DELIVERY_GAP', level: 'UNTRUSTED', message: 'Meta saw 40% of your orders.' }] }]]) } as never,
      });
      expect((await source('store-1', now)).map((d) => d.decision?.action).sort()).toEqual(['FILL_COSTS', 'FIX_TRACKING']);
    });
  });
});
