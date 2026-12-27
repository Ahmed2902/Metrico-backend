import type { DecisionDraft } from '../../../src/modules/intelligence/index.js';
import { describe, expect, it } from 'vitest';

import type { Forecast } from '../../../src/modules/inventory/forecast.model.js';
import { MIN_UNITS_SOLD, inventoryFindingDrafts, isEvidenceEnough, type ForecastFact, type InventoryFindingInput, type ProductSpend, type SlowMovingFact } from '../../../src/modules/inventory/inventory-findings.js';

const forecast = (over: Partial<Forecast> = {}): Forecast => ({
  state: 'FORECAST', reason: null, status: 'OK', stock: { available: 30, incoming: 0, position: 30 }, unitsPerDay: 2, daysOfCover: 15, daysOfCoverWithIncoming: 15,
  stockOutDate: '2026-03-25', stockOutDateWithIncoming: '2026-03-25', reorderPoint: 28, daysUntilReorder: 1, reorderDate: '2026-03-11', stockOutBeforeRestock: false,
  planning: { leadTimeDays: 14, safetyBufferDays: 7, merchantConfirmed: true, coverDays: 21 }, confidence: { level: 'HIGH', reasons: [] }, variability: { weeks: 4, weeklyCv: 0.1 }, velocityState: 'KNOWN', ...over,
});
const fact = (id: string, over: Partial<ForecastFact> = {}, f: Partial<Forecast> = {}): ForecastFact => ({ variantId: id, product: { id: `p-${id}`, title: `Product ${id}` }, variant: { displayName: 'Large', title: 'Large' }, unitsLast28: 56, forecast: forecast(f), ...over });
const reorder = { status: 'REORDER_NOW' as const, stock: { available: 20, incoming: 0, position: 20 }, daysOfCover: 10 };
const stockout = { ...reorder, stockOutBeforeRestock: true, daysOfCover: 10 };
const window = { from: '2026-02-10', to: '2026-03-09' };
const run = (over: Partial<InventoryFindingInput> = {}) => inventoryFindingDrafts({ window, forecasts: [], spend: [], slowMoving: null, ...over });
const spend = (productId: string, over: Partial<ProductSpend> = {}): ProductSpend => ({ productId, spend: 500, currency: 'EGP', mappingConfidence: 0.9, merchantConfirmed: true, exactMappedAdCount: 2, windowDays: 7, ...over });
const slow = (over: Partial<SlowMovingFact> = {}): SlowMovingFact => ({ asOf: '2026-03-10', currency: 'EGP', slowMovingDays: 90, totalValue: { amount: 100_000, state: 'KNOWN' }, unitCoverage: 1, slow: { variants: 5, units: 300, value: 40_000, shareOfValue: 0.4 }, topProducts: [{ title: 'Winter coat', value: 25_000 }], ...over });
const ids = (drafts: ReturnType<typeof run>) => drafts.map((d) => d.ruleId);

describe('Inventory findings: evidence gates (AHM-201)', () => {
  it('raise nothing for healthy stock', () => {
    expect(run({ forecasts: [fact('a')] })).toEqual([]);
  });

  it('reorder now fires for a confident forecast at the reorder point, with the numbers and the lead time in the evidence', () => {
    const [draft] = run({ forecasts: [fact('a', {}, reorder)] });
    expect(draft).toMatchObject({ ruleId: 'inventory_reorder_now', category: 'INVENTORY_RISK', entityType: 'VARIANT', entityId: 'a', severity: 'HIGH', evidenceQuality: 'HIGH', entityName: 'Product a (Large)' });
    expect(draft!.evidence).toMatchObject({ stockAvailable: 20, unitsPerDay: 2, reorderPoint: 28, leadTimeDays: 14, safetyBufferDays: 7, leadTimeConfirmed: true });
    expect(draft!.observationStart.toISOString()).toBe('2026-02-10T00:00:00.000Z');
  });

  it('stock-out before restock fires instead of reorder now for the same variant, and is critical within three days', () => {
    const drafts = run({ forecasts: [fact('a', {}, stockout), fact('b', {}, { ...stockout, daysOfCover: 2 })] });
    expect(ids(drafts)).toEqual(['inventory_stockout_before_restock', 'inventory_stockout_before_restock']);
    expect(drafts.map((d) => d.severity)).toEqual(['HIGH', 'CRITICAL']);
  });

  it('do not fire below the evidence gates', () => {
    const cases: Array<[string, ForecastFact]> = [
      ['too few units sold', fact('a', { unitsLast28: MIN_UNITS_SOLD - 1 }, stockout)],
      ['low confidence', fact('b', {}, { ...stockout, confidence: { level: 'LOW', reasons: ['x'] } })],
      ['not enough history', fact('c', {}, { ...stockout, state: 'NOT_ENOUGH_HISTORY' })],
      ['out of stock with too few units sold', fact('d', { unitsLast28: MIN_UNITS_SOLD - 1 }, { ...stockout, state: 'OUT_OF_STOCK' })],
      ['out of stock with no pace', fact('d', {}, { ...stockout, state: 'OUT_OF_STOCK', unitsPerDay: null, confidence: null })],
      ['no demand', fact('e', {}, { ...stockout, state: 'NO_DEMAND', unitsPerDay: 0 })],
      ['untracked stock', fact('f', {}, { ...stockout, stock: null })],
      ['no confidence computed', fact('g', {}, { ...stockout, confidence: null })],
    ];
    for (const [label, item] of cases) {
      expect(isEvidenceEnough(item), label).toBe(false);
      expect(run({ forecasts: [item], spend: [spend(item.product.id)] }), label).toEqual([]);
    }
  });

  it('say so when the lead time is only a starting value, and cap the confidence', () => {
    const [draft] = run({ forecasts: [fact('a', {}, { ...reorder, planning: { leadTimeDays: 14, safetyBufferDays: 7, merchantConfirmed: false, coverDays: 21 }, confidence: { level: 'MEDIUM', reasons: ['x'] } })] });
    expect(draft).toMatchObject({ severity: 'MEDIUM', evidenceQuality: 'MEDIUM' });
    expect(draft!.limitations.map((l) => l.code)).toContain('LEAD_TIME_NOT_CONFIRMED');
  });

  it('note that incoming units have an unknown arrival', () => {
    const [draft] = run({ forecasts: [fact('a', {}, { ...stockout, stock: { available: 20, incoming: 50, position: 70 } })] });
    expect(draft!.limitations.map((l) => l.code)).toContain('INCOMING_ARRIVAL_UNKNOWN');
  });
});

describe('A product that is already sold out', () => {
  const gone = { state: 'OUT_OF_STOCK' as const, status: 'REORDER_NOW' as const, stock: { available: 0, incoming: 0, position: 0 }, daysOfCover: 0, stockOutBeforeRestock: true, stockOutDate: '2026-03-10' };
  const margin = { unitContribution: { amount: 50, currency: 'EGP' } };
  const one = (over: Partial<ForecastFact> = {}, f: Partial<Forecast> = {}) => run({ forecasts: [fact('a', { ...margin, ...over }, { ...gone, ...f })] });

  it('says how many to order and what every day without it costs', () => {
    const [draft, ...rest] = one();
    expect(rest).toEqual([]);
    expect(draft).toMatchObject({ ruleId: 'inventory_sold_out', severity: 'CRITICAL', title: 'A product that was selling is sold out', decision: { action: 'RESTOCK' } });
    // 2 a day × (14 lead + 7 buffer + 30 after) = 102 units; 14 days empty × 2 a day × 50 = 1,400.
    expect(draft!.suggestedAction).toMatch(/^Order 102 units of Product a .* today\. An order placed today arrives in about 14 days\./);
    expect(draft!.decision!.moneyAtStake).toMatchObject({ expected: 1400, currency: 'EGP', horizonDays: 14 });
  });
  it('asks when the stock arrives, with no amount, once enough is on its way', () => {
    const [draft] = one({}, { stock: { available: 0, incoming: 200, position: 200 } });
    expect(draft!.suggestedAction).toMatch(/^Ask your supplier when the 200 units of Product a .* already coming will arrive\./);
    expect(draft!.decision!.moneyAtStake).toMatchObject({ state: 'UNKNOWN', expected: null });
  });
  it('counts no lost sales for a product Shopify still sells without stock', () => {
    const [draft] = one({ sellsWithoutStock: true });
    expect(draft).toMatchObject({ title: 'Customers are ordering a product you have none of', decision: { moneyAtStake: { state: 'UNKNOWN' } } });
  });
  it('says nothing about a product that was taken off sale', () => {
    expect(one({ product: { id: 'p-a', title: 'Old hoodie', status: 'ARCHIVED' } })).toEqual([]);
  });
  it('asks to pause the ads that lead to it, but not when customers can still order it', () => {
    const forecasts = (sellsWithoutStock: boolean) => [fact('a', { product: { id: 'p1', title: 'Hoodie' }, sellsWithoutStock }, gone)];
    const ads = run({ forecasts: forecasts(false), spend: [spend('p1')] }).find((d) => d.ruleId === 'inventory_ads_on_low_stock')!;
    expect(ads).toMatchObject({ severity: 'CRITICAL', title: 'Ads are sending traffic to a product that is sold out', summary: 'Hoodie is sold out, while ads mapped to it spent 500 EGP in the last 7 days.', decision: { action: 'HOLD' } });
    expect(ads.suggestedAction).toMatch(/^Pause the ads for Hoodie until its stock arrives/);
    expect(ids(run({ forecasts: forecasts(true), spend: [spend('p1')] }))).toEqual(['inventory_sold_out']);
  });
});

describe('Ads spending on a product about to run out (AHM-201)', () => {
  const risky = [fact('a', { product: { id: 'p1', title: 'Hoodie' } }, stockout)];

  it('fires with mapped spend, a confident mapping and enough of the product’s units at risk', () => {
    const drafts = run({ forecasts: risky, spend: [spend('p1')] });
    expect(ids(drafts)).toEqual(['inventory_stockout_before_restock', 'inventory_ads_on_low_stock']);
    const ads = drafts[1]!;
    expect(ads).toMatchObject({ category: 'INVENTORY_SPEND_CONFLICT', entityType: 'PRODUCT', entityId: 'p1', severity: 'CRITICAL', attributionPrecision: 'EXACT_PRODUCT', entityName: 'Hoodie' });
    expect(ads.evidence).toMatchObject({ mappedSpend: 500, currency: 'EGP', variantsAtRisk: 1, riskUnitShare: 1, mappedAdCount: 2 });
  });

  it('is high, not critical, when only the reorder point is reached', () => {
    const drafts = run({ forecasts: [fact('a', { product: { id: 'p1', title: 'Hoodie' } }, reorder)], spend: [spend('p1')] });
    expect(drafts.find((d) => d.ruleId === 'inventory_ads_on_low_stock')!.severity).toBe('HIGH');
  });

  it('does not fire without known, positive, confidently mapped spend', () => {
    for (const s of [spend('p1', { spend: null }), spend('p1', { spend: 0 }), spend('p1', { exactMappedAdCount: 0 }), spend('p1', { mappingConfidence: 0.5, merchantConfirmed: false })]) {
      expect(ids(run({ forecasts: risky, spend: [s] }))).not.toContain('inventory_ads_on_low_stock');
    }
    expect(ids(run({ forecasts: risky, spend: [spend('p1', { mappingConfidence: 0.5, merchantConfirmed: true })] }))).toContain('inventory_ads_on_low_stock');
  });

  it('does not fire when the at-risk variants are a small part of the product’s sales', () => {
    const forecasts = [fact('a', { product: { id: 'p1', title: 'Hoodie' }, unitsLast28: 12 }, stockout), fact('b', { product: { id: 'p1', title: 'Hoodie' }, unitsLast28: 100 })];
    expect(ids(run({ forecasts, spend: [spend('p1')] }))).toEqual(['inventory_stockout_before_restock']);
  });

  it('does not fire for a product whose spend is on another product', () => {
    expect(ids(run({ forecasts: risky, spend: [spend('other')] }))).toEqual(['inventory_stockout_before_restock']);
  });
});

describe('High stock value with low velocity (AHM-201)', () => {
  it('fires on a large slow-moving share of a costed stock value', () => {
    const [draft] = run({ slowMoving: slow() });
    expect(draft).toMatchObject({ ruleId: 'inventory_slow_moving_value', entityType: 'STORE', severity: 'MEDIUM', evidenceQuality: 'HIGH' });
    expect(draft!.evidence).toMatchObject({ slowMovingValue: 40_000, slowMovingShareOfValue: 0.4, slowMovingDays: 90, costCoverage: 1, topProducts: 'Winter coat' });
    expect(run({ slowMoving: slow({ slow: { variants: 5, units: 300, value: 60_000, shareOfValue: 0.6 } }) })[0]!.severity).toBe('HIGH');
  });

  it('labels a partly costed stock as partial and medium confidence', () => {
    const [draft] = run({ slowMoving: slow({ totalValue: { amount: 100_000, state: 'PARTIAL' }, unitCoverage: 0.85 }) });
    expect(draft).toMatchObject({ evidenceQuality: 'MEDIUM' });
    expect(draft!.limitations.map((l) => l.code)).toEqual(['COST_COVERAGE_PARTIAL']);
  });

  it('does not fire below the gates: unknown value, low cost coverage, small share, few variants, no value', () => {
    const below: Array<Partial<SlowMovingFact>> = [
      { totalValue: { amount: null, state: 'UNKNOWN' } },
      { unitCoverage: 0.5 },
      { unitCoverage: null },
      { slow: { variants: 5, units: 300, value: 10_000, shareOfValue: 0.1 } },
      { slow: { variants: 2, units: 300, value: 40_000, shareOfValue: 0.4 } },
      { slow: { variants: 5, units: 300, value: 0, shareOfValue: 0.4 } },
      { slow: { variants: 5, units: 300, value: 40_000, shareOfValue: null } },
    ];
    for (const over of below) expect(run({ slowMoving: slow(over) }), JSON.stringify(over)).toEqual([]);
  });
});

describe('Inventory findings: decisions and money at stake (AHM-253)', () => {
  const margin = { amount: 100, currency: 'EGP' };
  const decisionOf = (d: ReturnType<typeof run>[number] | undefined) => (d as unknown as { decision: DecisionDraft }).decision;

  it('prices a stock-out as the days empty × units a day × what a unit leaves', () => {
    const [draft] = run({ forecasts: [fact('a', { unitContribution: margin }, stockout)] });
    // lead 14 days, 10 days of cover → 4 days empty × 2 a day × 100
    expect(decisionOf(draft).action).toBe('RESTOCK');
    expect(decisionOf(draft).moneyAtStake).toMatchObject({ state: 'KNOWN', low: 800, expected: 800, high: 800, currency: 'EGP' });
    expect(decisionOf(draft).change).toMatchObject({ metric: 'Units to order', from: 0, to: 82, unit: 'UNITS' });
    expect(draft!.suggestedAction).toMatch(/^Order 82 units of Product a \(Large\) today/);
  });

  it('is PARTIAL when the lead time is only a starting value', () => {
    const [draft] = run({ forecasts: [fact('a', { unitContribution: margin }, { ...stockout, planning: { leadTimeDays: 14, safetyBufferDays: 7, merchantConfirmed: false, coverDays: 21 } })] });
    expect(decisionOf(draft).moneyAtStake?.state).toBe('PARTIAL');
  });

  it('prices reorder-now as the margin lost if the order waits the whole safety buffer', () => {
    const [draft] = run({ forecasts: [fact('a', { unitContribution: margin }, reorder)] });
    // wait 7 days, 14-day lead, 10 days of cover → 11 days empty × 2 × 100
    expect(decisionOf(draft).moneyAtStake).toMatchObject({ state: 'KNOWN', expected: 2200 });
    expect(draft!.suggestedAction).toMatch(/^Order 82 units of Product a \(Large\) by/);
  });

  it('leaves the amount Unknown, and says what is missing, when the unit margin is not known', () => {
    const [draft] = run({ forecasts: [fact('a', {}, stockout)] });
    expect(decisionOf(draft).moneyAtStake).toMatchObject({ state: 'UNKNOWN', low: null, expected: null });
    expect(decisionOf(draft).moneyAtStake?.basis).toMatch(/product cost/);
    expect(decisionOf(draft).blockedBy).toMatchObject([{ code: 'UNIT_MARGIN_UNKNOWN' }]);
  });

  it('prices ads on low stock as the daily mapped spend × the days the stock is gone', () => {
    const drafts = run({ forecasts: [fact('a', {}, stockout)], spend: [spend('p-a')] });
    const ads = drafts.find((d) => d.ruleId === 'inventory_ads_on_low_stock');
    // 500 over 7 days = 71.43 a day × 4 days
    expect(decisionOf(ads).action).toBe('HOLD');
    expect(decisionOf(ads).moneyAtStake).toMatchObject({ state: 'KNOWN', expected: 285.71, currency: 'EGP' });
  });

  it('leaves ads-on-low-stock Unknown when stock still lasts until a reorder could arrive', () => {
    const drafts = run({ forecasts: [fact('a', {}, reorder)], spend: [spend('p-a')] });
    const ads = drafts.find((d) => d.ruleId === 'inventory_ads_on_low_stock');
    expect(decisionOf(ads).moneyAtStake?.state).toBe('UNKNOWN');
  });

  it('shows the value tied up in slow stock as the amount, and names what to stop reordering', () => {
    const [draft] = run({ slowMoving: slow() });
    expect(decisionOf(draft).moneyAtStake).toMatchObject({ state: 'KNOWN', expected: 40_000, currency: 'EGP' });
    expect(draft!.suggestedAction).toMatch(/^Stop reordering Winter coat/);
  });

  it('marks slow-stock value PARTIAL when only part of the stock has a cost', () => {
    const [draft] = run({ slowMoving: slow({ totalValue: { amount: 100_000, state: 'PARTIAL' }, unitCoverage: 0.85 }) });
    expect(decisionOf(draft).moneyAtStake?.state).toBe('PARTIAL');
  });
});
