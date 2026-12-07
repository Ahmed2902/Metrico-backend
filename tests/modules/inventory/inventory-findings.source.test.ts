import { describe, expect, it, vi } from 'vitest';

import { INVENTORY_SPEND_PRODUCTS, createInventoryFindingSource, productSpend, slowMovingFact } from '../../../src/modules/inventory/inventory-findings.source.js';

const storeId = '11111111-1111-4111-8111-111111111111';
const now = new Date('2026-03-10T10:00:00Z');
const forecast = (over: Record<string, unknown> = {}) => ({
  state: 'FORECAST', reason: null, status: 'REORDER_NOW', stock: { available: 20, incoming: 0, position: 20 }, unitsPerDay: 2, daysOfCover: 10, daysOfCoverWithIncoming: 10, stockOutDate: '2026-03-20', stockOutDateWithIncoming: '2026-03-20', reorderPoint: 28, daysUntilReorder: 0, reorderDate: '2026-03-10',
  stockOutBeforeRestock: true, planning: { leadTimeDays: 14, safetyBufferDays: 7, merchantConfirmed: true, coverDays: 21 }, confidence: { level: 'HIGH', reasons: [] }, variability: { weeks: 4, weeklyCv: 0.1 }, velocityState: 'KNOWN', ...over,
});
const item = (id: string, productId: string, over: Record<string, unknown> = {}) => ({ variantId: id, product: { id: productId, title: `Product ${productId}`, status: 'ACTIVE' }, variant: { title: 'M', displayName: 'M', sku: null }, unitsLast28: 56, forecast: forecast(over) });
const valuation = (over: Record<string, unknown> = {}) => ({
  asOf: { date: '2026-03-10', timezone: 'UTC', currency: 'EGP' }, slowMovingDays: 90,
  totals: { value: { amount: 100_000, state: 'KNOWN' }, coverage: { unitCoverage: 1 } },
  slowMoving: { variants: 4, units: 200, value: 40_000, shareOfValue: 0.4 },
  items: [{ title: 'Coat', slowMoving: { value: 30_000 } }, { title: 'Scarf', slowMoving: { value: 10_000 } }, { title: 'Fresh', slowMoving: { value: 0 } }], ...over,
});
const detail = (spend: number | null, over: Record<string, unknown> = {}) => ({ current: { advertising: { spend } }, mapping: { confidence: 0.9, merchantConfirmed: true, exactMappedAdCount: 2, ...over } });

function setup(items: ReturnType<typeof item>[], over: { detail?: ReturnType<typeof vi.fn>; capture?: ReturnType<typeof vi.fn>; valuation?: unknown } = {}) {
  const computed = { facts: { context: { today: '2026-03-10', to: '2026-03-09', dates28: ['2026-02-10'] } }, items, truncated: false };
  const deps = {
    forecast: { compute: vi.fn().mockResolvedValue(computed), capture: over.capture ?? vi.fn().mockResolvedValue({ date: '2026-03-10', stored: items.length }) },
    valuation: { read: vi.fn().mockResolvedValue(over.valuation ?? valuation()) },
    productAds: { detail: over.detail ?? vi.fn().mockResolvedValue(detail(500)) },
  };
  return { deps, source: createInventoryFindingSource(deps as never) };
}

describe('Inventory findings source (AHM-201)', () => {
  it('raises stock, ad-spend and slow-moving findings from one forecast read and captures the trend from the same read', async () => {
    const { deps, source } = setup([item('v1', 'p1'), item('v2', 'p2', { status: 'OK', stockOutBeforeRestock: false })]);
    const drafts = await source(storeId, now);
    expect(drafts.map((d) => `${d.ruleId}:${d.entityId ?? 'store'}`)).toEqual(['inventory_stockout_before_restock:v1', 'inventory_ads_on_low_stock:p1', 'inventory_slow_moving_value:store']);
    expect(deps.forecast.compute).toHaveBeenCalledTimes(1);
    expect(deps.forecast.capture).toHaveBeenCalledWith(storeId, expect.objectContaining({ items: expect.any(Array) }));
    // Only the at-risk product has its ad spend read, over the last 7 days.
    expect(deps.productAds.detail).toHaveBeenCalledTimes(1);
    expect(deps.productAds.detail).toHaveBeenCalledWith(storeId, 'p1', expect.objectContaining({ days: 7, provider: 'ALL' }), now);
    expect(drafts[1]!.evidence).toMatchObject({ mappedSpend: 500, currency: 'EGP' });
    expect(drafts[2]!.evidence).toMatchObject({ topProducts: 'Coat, Scarf' });
  });

  it('reads no ad data for a store with no stock risk', async () => {
    const { deps, source } = setup([item('v2', 'p2', { status: 'OK', stockOutBeforeRestock: false })], { valuation: valuation({ slowMoving: { variants: 0, units: 0, value: 0, shareOfValue: 0 } }) });
    expect(await source(storeId, now)).toEqual([]);
    expect(deps.productAds.detail).not.toHaveBeenCalled();
  });

  it('keeps the stock findings when a product’s ad data cannot be read, and when the trend capture fails', async () => {
    const { source } = setup([item('v1', 'p1')], { detail: vi.fn().mockRejectedValue(new Error('no ads')), capture: vi.fn().mockRejectedValue(new Error('db down')) });
    expect((await source(storeId, now)).map((d) => d.ruleId)).toEqual(['inventory_stockout_before_restock', 'inventory_slow_moving_value']);
  });

  it('fails the run when the forecast or valuation cannot be read, so the last good findings stay', async () => {
    const { deps, source } = setup([item('v1', 'p1')]);
    deps.valuation.read.mockRejectedValue(new Error('cost model down'));
    await expect(source(storeId, now)).rejects.toThrow('cost model down');
    deps.forecast.compute.mockRejectedValue(new Error('db down'));
    await expect(source(storeId, now)).rejects.toThrow('db down');
  });

  it('reads the ad spend of at most the best-selling at-risk products', async () => {
    const many = Array.from({ length: INVENTORY_SPEND_PRODUCTS + 5 }, (_, i) => item(`v${i}`, `p${i}`, {}));
    const { deps, source } = setup(many);
    await source(storeId, now);
    expect(deps.productAds.detail).toHaveBeenCalledTimes(INVENTORY_SPEND_PRODUCTS);
  });

  it('maps the valuation and product-ads reads without inventing numbers', () => {
    expect(slowMovingFact(valuation() as never)).toMatchObject({ currency: 'EGP', unitCoverage: 1, slow: { shareOfValue: 0.4 }, topProducts: [{ title: 'Coat', value: 30_000 }, { title: 'Scarf', value: 10_000 }] });
    expect(productSpend(detail(null) as never, 'p1', 'EGP')).toMatchObject({ spend: null, productId: 'p1', windowDays: 7 });
  });
});
