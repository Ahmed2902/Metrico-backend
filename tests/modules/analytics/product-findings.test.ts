import { describe, expect, it, vi } from 'vitest';
import { createProductFindingSource } from '../../../src/modules/analytics/product-leaderboard/product-findings.source.js';
import { productFindingDrafts, type ProductFindingRow } from '../../../src/modules/analytics/product-leaderboard/product-findings.js';

const row = (over: { current?: Partial<ProductFindingRow['current']>; comparison?: Partial<ProductFindingRow['comparison']>; rate?: number | null; stock?: ProductFindingRow['stock']; status?: string; id?: string } = {}): ProductFindingRow => ({
  product: { id: over.id ?? 'p1', title: `Mug ${over.id ?? 'p1'}`, status: over.status ?? 'ACTIVE' },
  current: { soldUnits: 10, refundedUnits: 0, netUnits: 10, netProductRevenue: 1000, cogs: 400, contributionBeforeAds: 600, ...over.current },
  comparison: { soldUnits: 10, netUnits: 10, contributionBeforeAds: 600, ...over.comparison },
  returnRate: { value: over.rate === undefined ? 0 : over.rate },
  stock: over.stock === undefined ? { state: 'KNOWN', available: 20 } : over.stock,
});
const read = (rows: ProductFindingRow[], store: number | null = 5) =>
  productFindingDrafts({ currency: 'EGP', days: 30, range: { from: '2026-11-01', to: '2026-11-30' }, comparisonRange: { from: '2026-10-02', to: '2026-10-31' }, storeReturnRatePct: store, rows });
const ids = (rows: ProductFindingRow[], store?: number | null) => read(rows, store).map((d) => d.ruleId);

describe('product findings', () => {
  it('stays silent for a healthy product', () => expect(ids([row()])).toEqual([]));

  it('says how much is lost on each unit and what a week of it costs', () => {
    const [draft] = read([row({ current: { netProductRevenue: 1000, cogs: 1300, contributionBeforeAds: -300 } })]);
    expect(draft).toMatchObject({ ruleId: 'product_sold_at_loss', severity: 'HIGH', entityId: 'p1', evidence: { pricePerUnit: 100, costPerUnit: 130, productLoss: 300 } });
    expect(draft!.suggestedAction).toContain('at least 30 EGP a unit');
    expect(draft!.decision!.moneyAtStake).toMatchObject({ low: 70, horizonDays: 7, state: 'KNOWN' });
  });

  it('never calls an unknown profit a loss, nor judges a handful of units', () => {
    expect(ids([row({ current: { cogs: null, contributionBeforeAds: null } })])).toEqual([]);
    expect(ids([row({ current: { netUnits: 4, cogs: 1300, contributionBeforeAds: -300 } })])).toEqual([]);
    expect(ids([row({ current: { contributionBeforeAds: 0, cogs: 1000 } })])).toEqual([]);
  });

  it('flags a refund rate more than 10 points above the store, on enough units', () => {
    const bad = { soldUnits: 40, refundedUnits: 10, netUnits: 30, netProductRevenue: 3000, contributionBeforeAds: 1500, cogs: 1500 };
    const [draft] = read([row({ current: bad, rate: 25 })]);
    // 20 points above the store on 40 units is 8 units, at 50 profit each, over 30 days.
    expect(draft).toMatchObject({ ruleId: 'product_refunds_high', severity: 'HIGH', decision: { action: 'HOLD', moneyAtStake: { low: 93.33, horizonDays: 7 } } });
    expect(ids([row({ current: bad, rate: 15 })])).toEqual([]);
    expect(ids([row({ current: { ...bad, soldUnits: 19 }, rate: 25 })])).toEqual([]);
    expect(ids([row({ current: bad, rate: 25 })], null)).toEqual([]);
  });

  it('keeps the amount Unknown when the profit of a unit is', () => {
    const [draft] = read([row({ current: { soldUnits: 40, refundedUnits: 10, netUnits: 30, cogs: null, contributionBeforeAds: null }, rate: 25 })]);
    expect(draft!.decision!.moneyAtStake).toMatchObject({ low: null, expected: null, state: 'UNKNOWN' });
  });

  it('flags a product that sold and stopped only while it is on sale and known to be in stock', () => {
    const none = { soldUnits: 0, netUnits: 0, netProductRevenue: 0, cogs: null, contributionBeforeAds: null };
    expect(read([row({ current: none, rate: null })])[0]).toMatchObject({ ruleId: 'product_stopped_selling', decision: { action: 'FIX_LANDING', moneyAtStake: { low: 140 } } });
    for (const over of [{ stock: null }, { stock: { state: 'UNKNOWN' as const, available: null } }, { stock: { state: 'KNOWN' as const, available: 0 } }, { status: 'DRAFT' }, { comparison: { soldUnits: 7 } }])
      expect(ids([row({ current: none, rate: null, ...over })])).toEqual([]);
  });

  it('gives at most five of a kind, the most expensive first', () => {
    const found = read(Array.from({ length: 8 }, (_, i) => row({ id: `p${i}`, current: { cogs: 1100 + i * 10, contributionBeforeAds: -(100 + i * 10) } })));
    expect(found.map((d) => d.entityId)).toEqual(['p7', 'p6', 'p5', 'p4', 'p3']);
  });

  it('reads every product of the Products list without its pictures, and lets a failed read through', async () => {
    const leaderboard = vi.fn().mockResolvedValue({ currency: 'EGP', window: { days: 30, current: { from: '2026-11-01', to: '2026-11-30' }, comparison: { from: '2026-10-02', to: '2026-10-31' } }, ranking: { storeReturnRate: 5 }, items: [row({ current: { cogs: 1300, contributionBeforeAds: -300 } })] });
    expect((await createProductFindingSource({ read: leaderboard })('s1', new Date())).map((d) => d.ruleId)).toEqual(['product_sold_at_loss']);
    expect(leaderboard).toHaveBeenCalledWith('s1', expect.objectContaining({ days: 30, images: false }), expect.any(Date));
    await expect(createProductFindingSource({ read: vi.fn().mockRejectedValue(new Error('db')) })('s1', new Date())).rejects.toThrow('db');
  });
});
