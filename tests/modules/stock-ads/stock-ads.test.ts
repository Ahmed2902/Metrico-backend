import { describe, expect, it } from 'vitest';
import { headroomDraft, type AdsWeek, type CampaignDecisionInput, type DecisionWindow } from '../../../src/modules/ads/ads-decisions.js';
import type { AttributedTrust, CampaignProductSpend } from '../../../src/modules/ads/break-even.service.js';
import type { BreakEven } from '../../../src/modules/business-performance/index.js';
import type { ProductStock, SlowStock } from '../../../src/modules/inventory/index.js';
import { resolveDecisionPrecedence } from '../../../src/modules/intelligence/index.js';
import { stockAdsDrafts, type StockAdsCampaign, type StockAdsInput } from '../../../src/modules/stock-ads/stock-ads.js';

const now = new Date('2026-12-09T09:00:00Z');
const window: DecisionWindow = {
  now,
  currentStart: new Date('2026-12-02T00:00:00Z'),
  currentEnd: new Date('2026-12-08T23:59:59Z'),
  previousStart: new Date('2026-11-25T00:00:00Z'),
  previousEnd: new Date('2026-12-01T23:59:59Z'),
};
const trust = (roas: number | null, orders: number | null): AttributedTrust => ({ state: 'KNOWN', orders, roas, orderValueRoas: roas === null ? null : roas * 1.2, providerRoas: roas, roasGap: 0.05, note: '' });
const weekOf = (spend: number, roas: number | null, orders: number | null): AdsWeek => ({ from: '2026-12-02', to: '2026-12-08', spend, impressions: 50_000, providerRoas: roas, providerConversions: orders, attributed: trust(roas, orders) });
const breakEven: BreakEven = { roas: 2, cpa: 20, marginRatio: 0.5, state: 'KNOWN', coveredSpendShare: 1, neverBreaksEven: false, productsUsed: 2, missing: [], basis: 'test' };
/** A campaign well above break-even in both weeks: 700 a week (100 a day), 40 credited orders (17.5 each). */
const campaign = (over: Partial<CampaignDecisionInput> = {}): CampaignDecisionInput => ({
  id: 'c1', providerEntityId: 'p1', name: 'Best sellers', provider: 'META', currency: 'USD', storeCurrency: 'USD', budget: { amount: 100, mode: 'DAILY' }, lastEditedAt: null,
  current: weekOf(700, 3.2, 40), previous: weekOf(700, 3.1, 39), breakEven, spendShare: 0.5, ...over,
});
const stock = (over: Partial<ProductStock> = {}): ProductStock => ({
  productId: 'p-a', title: 'Linen shirt', state: 'KNOWN', reason: null, unitsLast28: 56, unitsPerDay: 2, available: 60, incoming: 0, daysOfCover: 30, atRisk: false, stockOutBeforeRestock: false, constrained: null,
  leadTimeDays: 14, safetyBufferDays: 7, leadTimeConfirmed: true, unitContribution: 30, currency: 'USD', confidence: 'HIGH', ...over,
});
const lowStock = (over: Partial<ProductStock> = {}): ProductStock =>
  stock({ available: 12, daysOfCover: 6, atRisk: true, stockOutBeforeRestock: true, constrained: { variants: 1, available: 12, incoming: 0, unitsPerDay: 2, unitsToOrder: 42 }, ...over });
const spendOn = (...rows: Array<[string, number]>): CampaignProductSpend => ({ campaignId: 'c1', totalSpend: rows.reduce((s, [, v]) => s + v, 0), unmappedSpend: 0, products: rows.map(([productId, spend]) => ({ productId, spend })) });

function run(over: { campaign?: Partial<CampaignDecisionInput>; stocks?: ProductStock[]; spend?: CampaignProductSpend | null; slow?: SlowStock[]; advertised?: string[]; raise?: boolean } = {}) {
  const c = campaign(over.campaign);
  const raise = over.raise === false ? null : ((headroomDraft(c, window)?.evidence.raiseShare as number | undefined) ?? null);
  const entry: StockAdsCampaign = { campaign: c, raiseShare: raise, spend: over.spend === undefined ? spendOn(['p-a', 700]) : over.spend };
  const input: StockAdsInput = { window, storeCurrency: 'USD', campaigns: [entry], products: new Map((over.stocks ?? [stock()]).map((s) => [s.productId, s])), slow: over.slow ?? [], advertisedProductIds: new Set(over.advertised ?? ['p-a']) };
  return { drafts: stockAdsDrafts(input), raise };
}
const ruleIds = (drafts: ReturnType<typeof run>['drafts']) => drafts.map((d) => d.ruleId);

describe('stock_ads_scale_blocked', () => {
  it('holds a campaign that has headroom when the extra orders would use the stock up before a reorder could arrive', () => {
    // 30 units at 2 a day last 15 days, just over the 14-day lead time, so the product is not running out yet. A 20% raise brings more orders and tips it under.
    const { drafts } = run({ stocks: [stock({ available: 30, daysOfCover: 15 })] });
    const draft = drafts.find((d) => d.ruleId === 'stock_ads_scale_blocked')!;
    expect(draft).toBeDefined();
    expect(draft.decision?.action).toBe('HOLD');
    expect(draft.entityType).toBe('CAMPAIGN');
    expect(draft.decision?.change).toMatchObject({ metric: 'Units to order', unit: 'UNITS' });
    expect(draft.decision?.because?.map((b) => b.domain)).toEqual(expect.arrayContaining(['STOCK', 'ADS']));
    expect(draft.decision?.blockedBy?.[0]?.code).toBe('STOCK_WOULD_RUN_OUT');
    // The extra spend is an assumption-backed amount: Partial, never Known.
    expect(draft.decision?.moneyAtStake?.state).toBe('PARTIAL');
    expect(draft.limitations.map((l) => l.code)).toContain('UNITS_PER_ORDER_ASSUMED');
  });

  it('stays quiet when the stock covers the extra orders', () => {
    expect(ruleIds(run({ stocks: [stock({ available: 200, daysOfCover: 100 })] }).drafts)).toEqual([]);
  });

  it('stays quiet when the campaign is not a raise candidate', () => {
    expect(ruleIds(run({ raise: false, stocks: [stock({ available: 30, daysOfCover: 15 })] }).drafts)).not.toContain('stock_ads_scale_blocked');
  });

  it('keeps the campaign from carrying a SCALE and a stock decision at once', () => {
    const c = campaign();
    const scale = headroomDraft(c, window)!;
    const { drafts } = run({ stocks: [stock({ available: 30, daysOfCover: 15 })] });
    const findings = [scale, ...drafts].map((d) => ({ ruleId: d.ruleId, subject: { type: d.entityType, id: d.entityId }, why: d.summary, decision: d.decision ? { ...d.decision, target: { type: d.entityType, id: d.entityId, name: d.entityName ?? null }, change: d.decision.change ?? null, moneyAtStake: { low: d.decision.moneyAtStake?.low ?? null, expected: d.decision.moneyAtStake?.expected ?? null, high: d.decision.moneyAtStake?.high ?? null, currency: 'USD', state: d.decision.moneyAtStake?.state ?? 'UNKNOWN', horizonDays: null, basis: '' }, because: d.decision.because ?? [], blockedBy: d.decision.blockedBy ?? [], reviewAfterDays: 7, alsoConsidered: [] } : null }));
    const resolved = resolveDecisionPrecedence(findings as never);
    const actions = (resolved as typeof findings).filter((f) => f.decision?.target.id === 'c1').map((f) => f.decision!.action);
    expect(actions).toEqual(['HOLD']);
  });
});

describe('stock_ads_run_out_before_restock', () => {
  it('cuts a campaign whose product runs out before a reorder could arrive, with the spend that would land on an empty shelf', () => {
    const draft = run({ stocks: [lowStock()] }).drafts.find((d) => d.ruleId === 'stock_ads_run_out_before_restock')!;
    expect(draft.decision?.action).toBe('CUT');
    // 100 a day × 100% share × (14-day lead time − 6 days of cover) = 800
    expect(draft.decision?.moneyAtStake).toMatchObject({ state: 'KNOWN', expected: 800, currency: 'USD' });
    expect(draft.decision?.change).toMatchObject({ metric: 'Daily budget', from: 100 });
    expect(draft.decision?.change?.to).toBe(50); // capped at the usual 50% cut
    expect(draft.suggestedAction).toContain('42 units');
    expect(draft.limitations.map((l) => l.code)).not.toContain('LEAD_TIME_NOT_CONFIRMED');
  });

  it('says the product is sold out once nothing is left', () => {
    const { drafts } = run({ stocks: [lowStock({ available: 0, daysOfCover: 0, constrained: { variants: 1, available: 0, incoming: 0, unitsPerDay: 2, unitsToOrder: 102 } })] });
    expect(ruleIds(drafts)).toEqual(['stock_ads_run_out_before_restock']);
    expect(drafts[0]).toMatchObject({ severity: 'CRITICAL', title: 'Best sellers is spending on a product that is sold out' });
    expect(drafts[0]!.summary).toContain('Linen shirt is sold out and a reorder takes 14 days to arrive');
    expect(drafts[0]!.suggestedAction).toContain('Until then the ads send shoppers to an empty shelf.');
    // 100 a day × 14 days with nothing to sell.
    expect(drafts[0]!.decision?.moneyAtStake).toMatchObject({ expected: 1400 });
  });

  it('is the only stock decision on the campaign, and beats the raise', () => {
    const { drafts } = run({ stocks: [lowStock()] });
    expect(ruleIds(drafts)).toEqual(['stock_ads_run_out_before_restock']);
  });

  it('makes the amount Partial and says so when the lead time is only a starting value', () => {
    const draft = run({ stocks: [lowStock({ leadTimeConfirmed: false })] }).drafts[0]!;
    expect(draft.decision?.moneyAtStake?.state).toBe('PARTIAL');
    expect(draft.limitations.map((l) => l.code)).toContain('LEAD_TIME_NOT_CONFIRMED');
  });

  it('only counts a product that takes a real share of the spend', () => {
    const spend = spendOn(['p-a', 100], ['p-b', 600]);
    const { drafts } = run({ spend, stocks: [lowStock(), stock({ productId: 'p-b', title: 'Tote' })] });
    // p-a is 14% of the spend: below the 25% bar, so the campaign is not cut for it.
    expect(ruleIds(drafts)).not.toContain('stock_ads_run_out_before_restock');
  });
});

describe('stock_ads_stock_unknown', () => {
  it('asks for the stock and lead time instead of guessing when a product behind a raise candidate has no trusted forecast', () => {
    const unknown = stock({ state: 'UNKNOWN', reason: 'Stock is not tracked for this product.', unitsPerDay: null, available: null, daysOfCover: null, leadTimeDays: null, safetyBufferDays: null });
    const draft = run({ stocks: [unknown] }).drafts.find((d) => d.ruleId === 'stock_ads_stock_unknown')!;
    expect(draft.decision?.action).toBe('HOLD');
    expect(draft.decision?.moneyAtStake?.state).toBe('UNKNOWN');
    expect(draft.decision?.moneyAtStake?.expected).toBeNull();
    expect(draft.decision?.blockedBy?.[0]?.code).toBe('STOCK_NOT_KNOWN');
    expect(draft.suggestedAction).toContain('lead time');
  });

  it('treats a product the forecast has never seen as unknown too', () => {
    expect(ruleIds(run({ stocks: [] }).drafts)).toEqual(['stock_ads_stock_unknown']);
  });

  it('says nothing for a campaign that is not a raise candidate', () => {
    expect(ruleIds(run({ raise: false, stocks: [] }).drafts)).toEqual([]);
  });
});

describe('unmapped ads', () => {
  it('raises nothing for a campaign whose ads are not linked to any product', () => {
    const none: CampaignProductSpend = { campaignId: 'c1', totalSpend: 700, unmappedSpend: 700, products: [] };
    expect(run({ spend: none, stocks: [lowStock()] }).drafts).toEqual([]);
    expect(run({ spend: null, stocks: [lowStock()] }).drafts).toEqual([]);
  });

  it('flags the part of the spend that is not linked, and makes the amount Partial', () => {
    const spend: CampaignProductSpend = { campaignId: 'c1', totalSpend: 1000, unmappedSpend: 300, products: [{ productId: 'p-a', spend: 700 }] };
    const draft = run({ spend, stocks: [lowStock()] }).drafts[0]!;
    expect(draft.limitations.map((l) => l.code)).toContain('UNMAPPED_SPEND');
    expect(draft.decision?.moneyAtStake?.state).toBe('PARTIAL');
  });
});

describe('stock_ads_wrong_product_pushed', () => {
  const two = spendOn(['p-a', 560], ['p-b', 140]);
  const tote = stock({ productId: 'p-b', title: 'Tote bag', unitContribution: 44, daysOfCover: 60 });

  it('names the product the campaign leads with and the one with stock and a better margin', () => {
    const draft = run({ spend: two, raise: false, stocks: [lowStock({ unitContribution: 30 }), tote] }).drafts.find((d) => d.ruleId === 'stock_ads_wrong_product_pushed')!;
    expect(draft).toBeDefined();
    expect(draft.entityType).toBe('PRODUCT');
    expect(draft.entityId).toBe('p-a');
    expect(draft.decision?.action).toBe('HOLD');
    expect(draft.decision?.because?.map((b) => b.domain)).toEqual(expect.arrayContaining(['STOCK', 'ADS', 'MARGIN']));
    // What the other product would earn is a guess about shoppers: Unknown, not a number.
    expect(draft.decision?.moneyAtStake?.state ?? 'UNKNOWN').toBe('UNKNOWN');
  });

  it('needs both margins known', () => {
    expect(ruleIds(run({ spend: two, raise: false, stocks: [lowStock({ unitContribution: null }), tote] }).drafts)).not.toContain('stock_ads_wrong_product_pushed');
    expect(ruleIds(run({ spend: two, raise: false, stocks: [lowStock(), { ...tote, unitContribution: null }] }).drafts)).not.toContain('stock_ads_wrong_product_pushed');
  });

  it('does not fire when the other product earns less per unit', () => {
    expect(ruleIds(run({ spend: two, raise: false, stocks: [lowStock({ unitContribution: 60 }), tote] }).drafts)).not.toContain('stock_ads_wrong_product_pushed');
  });
});

describe('stock_ads_overstock_push', () => {
  const slow: SlowStock = { productId: 'p-slow', title: 'Winter scarf', value: 1200, units: 40, currency: 'USD', costCoverage: 1 };
  const scarf = stock({ productId: 'p-slow', title: 'Winter scarf', state: 'UNKNOWN', unitContribution: 25, unitsPerDay: null, available: null, daysOfCover: null });

  it('suggests a test budget for slow stock with a known margin and no ad spend, with the cash tied up as the amount', () => {
    const draft = run({ raise: false, spend: null, slow: [slow], stocks: [scarf] }).drafts.find((d) => d.ruleId === 'stock_ads_overstock_push')!;
    expect(draft.decision?.action).toBe('SCALE');
    expect(draft.entityType).toBe('PRODUCT');
    expect(draft.decision?.moneyAtStake).toMatchObject({ state: 'KNOWN', expected: 1200 });
    expect(draft.decision?.moneyAtStake?.basis).toContain('cash tied up');
  });

  it('skips a product that already has ad spend', () => {
    expect(ruleIds(run({ raise: false, spend: null, slow: [slow], stocks: [scarf], advertised: ['p-slow'] }).drafts)).toEqual([]);
  });

  it('skips a product whose margin is not known, rather than guessing it pays', () => {
    expect(ruleIds(run({ raise: false, spend: null, slow: [slow], stocks: [{ ...scarf, unitContribution: null }] }).drafts)).toEqual([]);
  });

  it('skips stock whose cost is only partly known, and marks a mostly known one Partial', () => {
    expect(ruleIds(run({ raise: false, spend: null, slow: [{ ...slow, costCoverage: 0.5 }], stocks: [scarf] }).drafts)).toEqual([]);
    const partial = run({ raise: false, spend: null, slow: [{ ...slow, costCoverage: 0.9 }], stocks: [scarf] }).drafts[0]!;
    expect(partial.decision?.moneyAtStake?.state).toBe('PARTIAL');
  });
});
