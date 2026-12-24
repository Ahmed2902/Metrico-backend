import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../src/errors/app-error.js';
import { addDateDays } from '../../../src/lib/store-dates.js';
import { PriceChangesService, priceChangesQuerySchema } from '../../../src/modules/business-performance/price-changes.service.js';
import type { ExactProductSpend } from '../../../src/modules/intelligence/index.js';
import type { OrderOutcomeDay, OrderPriceDay, PriceChange } from '../../../src/modules/business-performance/price-changes.js';

const NOW = new Date('2026-04-20T10:00:00.000Z');
const query = (over: object = {}) => priceChangesQuerySchema.parse(over);
const recorded: PriceChange = { id: 'c1', variantId: 'v1', productId: 'p1', changedOn: '2026-04-01', oldPrice: 100, newPrice: 80, source: 'SHOPIFY' };

function setup(over: { recordingSince?: Date | null; changes?: PriceChange[]; orders?: OrderPriceDay[]; courier?: boolean; spend?: () => Promise<ExactProductSpend>; variant?: object; soldUntil?: string; snapshots?: Map<string, unknown[]>; outcomes?: Map<string, Map<string, OrderOutcomeDay>>; profitAfter?: number } = {}) {
  const changes = over.changes ?? [recorded];
  const dates = Array.from({ length: 90 }, (_, i) => addDateDays('2026-04-19', -i));
  const repository = {
    recordingSince: vi.fn().mockResolvedValue(over.recordingSince === undefined ? new Date('2025-01-01T00:00:00Z') : over.recordingSince),
    firstOrderAt: vi.fn().mockResolvedValue(new Date('2025-01-01T00:00:00Z')),
    recordedPage: vi.fn(async (p: { offset: number; limit: number }) => ({ total: changes.length, items: changes.slice(p.offset, p.offset + p.limit) })),
    recordedForProducts: vi.fn().mockResolvedValue(changes),
    orderPrices: vi.fn().mockResolvedValue({ rows: over.orders ?? [], capped: false }),
    variants: vi.fn(async (_s: string, ids: string[]) => ids.map((id) => ({ id, title: 'Default Title', price: 80, deletedAt: null, shopifyCreatedAt: null, productId: 'p1', product: { title: 'Tee' }, inventoryPolicy: 'DENY', inventoryItem: null, ...over.variant }))),
    variantDays: vi.fn().mockResolvedValue(new Map([['v1', new Map(dates.map((d) => [d, { netRevenue: 200, profit: d < '2026-04-01' ? 100 : (over.profitAfter ?? 50), pendingLines: 0, revenueUnknownLines: 0, costUnknownLines: 0, unplacedRefundLines: 0, listTotal: 200, discountTotal: 0 }]))]])),
    dailyUnits: vi.fn().mockResolvedValue(new Map()),
    orderOutcomes: vi.fn().mockResolvedValue(over.outcomes ?? new Map()),
  };
  const inventory = {
    storeSettings: vi.fn().mockResolvedValue({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }),
    locations: vi.fn().mockResolvedValue([{ id: 'l1', name: 'W', isActive: true, deletedAt: null, fulfillsOnlineOrders: true, countsTowardStock: null }]),
    snapshotsBulk: vi.fn().mockResolvedValue(over.snapshots ?? new Map()),
    courierConnected: vi.fn().mockResolvedValue(over.courier ?? false),
    dailyDemand: vi.fn().mockResolvedValue(dates.filter((d) => d <= (over.soldUntil ?? d)).map((date) => ({ variantId: 'v1', date, units: 2, refundedUnits: 0, refusedUnits: 0 }))),
  };
  const scope = { resolve: vi.fn().mockResolvedValue({ accounts: [{ id: 'a1', timezone: 'Africa/Cairo' }] }) };
  const spend = { exactDailySpend: vi.fn(over.spend ?? (async () => ({ rows: [], accounts: [] }))) };
  const service = new PriceChangesService(repository as never, inventory as never, { scope: scope as never, spend: spend as never }, () => NOW);
  return { service, repository, inventory, spend };
}

describe('PriceChangesService', () => {
  it('returns the contract shape, with an assumed-sales note without a courier', async () => {
    const { service, repository } = setup();
    const res = await service.read('s1', query());
    expect(res).toMatchObject({ currency: 'EGP', recordingSince: '2025-01-01', courier: { connected: false, note: 'Sales are assumed at order creation.' }, pagination: { page: 1, limit: 20, total: 1 } });
    // 2 to 19 April is 18 days: two whole weeks. 14 x -50 = -700. Two standard errors: 2 x sqrt(28 x (50 x 50 + 25 x 25)) / 14 = 42.3.
    expect(res.items[0]).toMatchObject({ id: 'c1', productTitle: 'Tee', variantTitle: null, windowDays: 14, verdict: 'WORSE', changePercent: -20, change: { profitPerDay: -50, profitTotal: -700 } });
    expect(res.items[0]).not.toHaveProperty('currentPrice');
    // Recording started long before the period, so past orders are not read.
    expect(repository.orderPrices).not.toHaveBeenCalled();
  });

  it('says what a connected courier changes', async () => {
    const res = await setup({ courier: true }).service.read('s1', query());
    expect(res.courier).toMatchObject({ connected: true, note: expect.stringContaining('refused still counts as sold until Shopify shows it') });
  });

  it('pages recorded changes first, then older ones read from orders', async () => {
    const row = (date: string, price: number, orders: number): OrderPriceDay => ({ variantId: 'v1', productId: 'p1', date, price, orders, firstLineId: `l-${date}` });
    const orders = [row('2026-02-25', 90, 2), row('2026-02-26', 90, 2), row('2026-03-01', 100, 2), row('2026-03-02', 100, 2)];
    const { service } = setup({ recordingSince: new Date('2026-03-20T00:00:00Z'), orders });
    const all = await service.read('s1', query());
    expect(all.pagination.total).toBe(2);
    expect(all.items.map((i) => [i.source, i.changedOn])).toEqual([['SHOPIFY', '2026-04-01'], ['ORDERS', '2026-03-01']]);
    const second = await service.read('s1', query({ page: 2, limit: 1 }));
    expect(second.items.map((i) => i.source)).toEqual(['ORDERS']);
    expect((await service.read('s1', query({ page: 3, limit: 1 }))).items).toEqual([]);
  });

  it('keeps a change on the day recording started, unless Shopify recorded the same one, and none after that day', async () => {
    const row = (date: string, price: number): OrderPriceDay => ({ variantId: 'v1', productId: 'p1', date, price, orders: 2, firstLineId: `l-${date}` });
    const orders = [row('2026-03-10', 100), row('2026-03-11', 100), row('2026-03-12', 80), row('2026-03-13', 80)];
    const sources = async (recordingSince: string, changes: PriceChange[]) => (await setup({ recordingSince: new Date(recordingSince), orders, changes }).service.read('s1', query())).items.map((i) => i.source);
    expect(await sources('2026-03-12T09:00:00Z', [])).toEqual(['ORDERS']);
    expect(await sources('2026-03-11T09:00:00Z', [])).toEqual([]);
    expect(await sources('2026-03-12T09:00:00Z', [{ ...recorded, changedOn: '2026-03-12' }])).toEqual(['SHOPIFY']);
  });

  it('gives the day recording started in the store time zone', async () => {
    // 23:30 UTC on 1 January is already 2 January in Cairo.
    expect((await setup({ recordingSince: new Date('2025-01-01T23:30:00Z') }).service.read('s1', query())).recordingSince).toBe('2025-01-02');
    expect((await setup({ recordingSince: null, changes: [] }).service.read('s1', query())).recordingSince).toBeNull();
  });

  it('does not compare a recorded change across a price move whose day is not known', async () => {
    const row = (date: string, price: number): OrderPriceDay => ({ variantId: 'v1', productId: 'p1', date, price, orders: 2, firstLineId: `l-${date}` });
    const orders = [row('2026-03-10', 90), row('2026-03-11', 90), row('2026-03-20', 100), row('2026-03-21', 100)];
    const res = await setup({ recordingSince: new Date('2026-03-25T00:00:00Z'), orders }).service.read('s1', query());
    // 90 became 100 between 12 and 20 March, so the days before 1 April can only start on 21 March: 11 days, one whole week.
    expect(res.items).toEqual([expect.objectContaining({ source: 'SHOPIFY', windowDays: 7, before: expect.objectContaining({ from: '2026-03-25' }) })]);
  });

  it('is not cut by a gap in the orders that a change recorded on the first recording day explains', async () => {
    const row = (date: string, price: number): OrderPriceDay => ({ variantId: 'v1', productId: 'p1', date, price, orders: 2, firstLineId: `l-${date}` });
    // The last order at 100 was on 14 March, the first at 80 on 20 March, the day recording started and Shopify gave the change.
    const orders = [row('2026-03-13', 100), row('2026-03-14', 100), row('2026-03-20', 80), row('2026-03-21', 80)];
    const items = async (change: object) => (await setup({ recordingSince: new Date('2026-03-20T07:00:00Z'), orders, changes: [{ ...recorded, changedOn: '2026-03-20', ...change }] }).service.read('s1', query())).items;
    // 21 March to 19 April is 30 days, so the full 28.
    expect(await items({})).toEqual([expect.objectContaining({ source: 'SHOPIFY', windowDays: 28 })]);
    // Another change does not explain 100 to 80: 16 to 19 March are 4 days.
    expect(await items({ newPrice: 70 })).toEqual([expect.objectContaining({ source: 'SHOPIFY', windowDays: 4, verdict: 'TOO_EARLY' })]);
  });

  it('holds back a better result while the share lost before can still be lost after, and asks for parcels only with a courier', async () => {
    // 100 a day before (50 a unit), 200 after (100 a unit), 14 days a side. Two standard errors: 2 x sqrt(28 x (2500 + 10000)) / 14 = 84.5.
    // One of the two units ordered each day before was lost: half of 200 is 100, the same as before.
    const outcomes = (lostBefore: number) => new Map([['v1', new Map([
      ...Array.from({ length: 14 }, (_, i) => [addDateDays('2026-03-18', i), { orderedUnits: 2, removedUnits: lostBefore, lostUnits: lostBefore }] as const),
      ...Array.from({ length: 14 }, (_, i) => [addDateDays('2026-04-02', i), { orderedUnits: 2, removedUnits: 0, lostUnits: 0 }] as const),
    ])]]);
    for (const courier of [true, false]) {
      const { service, repository } = setup({ profitAfter: 200, outcomes: outcomes(1), courier });
      const item = (await service.read('s1', query())).items[0]!;
      expect(item).toMatchObject({ verdict: 'NO_CLEAR_CHANGE', after: { profitPerDay: 200 }, change: { profitPerDay: 100 }, message: expect.stringContaining('Recent orders can still be cancelled or refunded') });
      expect(repository.orderOutcomes).toHaveBeenCalledWith(expect.objectContaining({ storeId: 's1', variantIds: ['v1'], courierConnected: courier }));
      expect((await service.recent('s1', 60, 10)).items[0]!.verdict).toBe('NO_CLEAR_CHANGE');
    }
    expect((await setup({ profitAfter: 200, outcomes: outcomes(0) }).service.read('s1', query())).items[0]!.verdict).toBe('BETTER');
  });

  it('counts only the days before the variant was deleted', async () => {
    const res = await setup({ variant: { deletedAt: new Date('2026-04-10T09:00:00Z') }, soldUntil: '2026-04-10' }).service.read('s1', query());
    expect(res.items[0]!.after).toMatchObject({ inStockDays: 9, units: 18, unitsPerDay: 2 });
  });

  it('never leaves out a day for stock when the variant keeps selling at zero', async () => {
    const snapshots = new Map([['i1', [{ locationId: 'l1', observedAt: new Date('2026-03-01T00:00:00Z'), available: 0, onHand: 0, committed: 0, incoming: 0 }]]]);
    const inventoryItem = { id: 'i1', tracked: true, deletedAt: null };
    const after = async (inventoryPolicy: string) => (await setup({ snapshots, soldUntil: '2026-04-10', variant: { inventoryPolicy, inventoryItem } }).service.read('s1', query())).items[0]!;
    // 2 to 15 April. The nine days it sold on count either way; the five without a sale only when it could still be ordered.
    expect((await after('DENY')).after).toMatchObject({ inStockDays: 9, units: 18 });
    const oversells = await after('CONTINUE');
    expect(oversells.after).toMatchObject({ inStockDays: 14, units: 18 });
    expect(oversells.alsoChanged.map((a) => a.key)).not.toContain('OUT_OF_STOCK');
  });

  describe('ad spend', () => {
    const account = { productId: 'p1', accountId: 'a1', firstDay: '2026-01-01', lastSyncedAt: new Date('2026-04-20T01:00:00Z') };
    const spent = { productId: 'p1', accountId: 'a1', currency: 'EGP', date: '2026-03-20', spend: 900 };
    const keys = async (spend: ExactProductSpend) => (await setup({ spend: async () => spend }).service.read('s1', query())).items[0]!.alsoChanged.map((a) => a.key);

    it('is named when every account with an ad for the product has results for the whole window', async () => {
      expect(await keys({ rows: [spent], accounts: [account] })).toEqual(['AD_SPEND']);
      expect(await keys({ rows: [], accounts: [account] })).toEqual([]);
    });

    it('is left out when results are missing or older than the window, because missing is not zero', async () => {
      for (const over of // The window is 18 March to 15 April.
      [{ firstDay: '2026-03-19' }, { firstDay: null }, { lastSyncedAt: new Date('2026-04-15T12:00:00Z') }, { lastSyncedAt: null }]) {
        expect(await keys({ rows: [spent], accounts: [{ ...account, ...over }] }), JSON.stringify(over)).toEqual([]);
      }
    });

    it('is left out when part of the spend is in another currency or in an account that is not in scope', async () => {
      for (const over of [{ currency: 'USD' }, { currency: null }, { accountId: 'a2' }]) expect(await keys({ rows: [spent, { ...spent, ...over }], accounts: [account] }), JSON.stringify(over)).toEqual([]);
    });
  });

  it('still answers when ad spend cannot be read, without claiming ads did not move', async () => {
    const { service } = setup({ spend: async () => { throw new AppError('Plan', 403, 'PLAN_AD_CHANNEL_LIMIT'); } });
    const res = await service.read('s1', query());
    expect(res.items[0]!.alsoChanged).toEqual([]);
    expect(res.items[0]!.verdict).toBe('WORSE');
  });

  it('checks its query', () => {
    expect(query()).toEqual({ days: 90, page: 1, limit: 20 });
    for (const bad of [{ days: 6 }, { days: 366 }, { days: 7.5 }, { limit: 101 }, { page: 0 }, { productId: 'x' }]) expect(priceChangesQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});
