import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../src/errors/app-error.js';
import { addDateDays } from '../../../src/lib/store-dates.js';
import { PriceChangesService, priceChangesQuerySchema } from '../../../src/modules/business-performance/price-changes.service.js';
import type { OrderPriceDay, PriceChange } from '../../../src/modules/business-performance/price-changes.js';

const NOW = new Date('2026-04-20T10:00:00.000Z');
const query = (over: object = {}) => priceChangesQuerySchema.parse(over);
const recorded: PriceChange = { id: 'c1', variantId: 'v1', productId: 'p1', changedOn: '2026-04-01', oldPrice: 100, newPrice: 80, source: 'SHOPIFY' };

function setup(over: { recordingSince?: Date | null; changes?: PriceChange[]; orders?: OrderPriceDay[]; courier?: boolean; spend?: () => Promise<never[]> } = {}) {
  const changes = over.changes ?? [recorded];
  const dates = Array.from({ length: 90 }, (_, i) => addDateDays('2026-04-19', -i));
  const repository = {
    recordingSince: vi.fn().mockResolvedValue(over.recordingSince === undefined ? new Date('2025-01-01T00:00:00Z') : over.recordingSince),
    firstOrderAt: vi.fn().mockResolvedValue(new Date('2025-01-01T00:00:00Z')),
    recordedPage: vi.fn(async (p: { offset: number; limit: number }) => ({ total: changes.length, items: changes.slice(p.offset, p.offset + p.limit) })),
    recordedForProducts: vi.fn().mockResolvedValue(changes),
    orderPrices: vi.fn().mockResolvedValue({ rows: over.orders ?? [], capped: false }),
    variants: vi.fn(async (_s: string, ids: string[]) => ids.map((id) => ({ id, title: 'Default Title', price: 80, deletedAt: null, shopifyCreatedAt: null, productId: 'p1', product: { title: 'Tee' }, inventoryItem: null }))),
    variantDays: vi.fn().mockResolvedValue(new Map([['v1', new Map(dates.map((d) => [d, { netRevenue: 200, profit: d < '2026-04-01' ? 100 : 50, pendingLines: 0, revenueUnknownLines: 0, costUnknownLines: 0, listTotal: 200, discountTotal: 0 }]))]])),
    dailyUnits: vi.fn().mockResolvedValue(new Map()),
  };
  const inventory = {
    storeSettings: vi.fn().mockResolvedValue({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }),
    locations: vi.fn().mockResolvedValue([]),
    snapshotsBulk: vi.fn().mockResolvedValue(new Map()),
    courierConnected: vi.fn().mockResolvedValue(over.courier ?? false),
    dailyDemand: vi.fn().mockResolvedValue(dates.map((date) => ({ variantId: 'v1', date, units: 2, refundedUnits: 0, refusedUnits: 0 }))),
  };
  const scope = { resolve: vi.fn().mockResolvedValue({ accounts: [{ id: 'a1' }] }) };
  const spend = { exactDailySpend: vi.fn(over.spend ?? (async () => [])) };
  const service = new PriceChangesService(repository as never, inventory as never, { scope: scope as never, spend: spend as never }, () => NOW);
  return { service, repository, inventory, spend };
}

describe('PriceChangesService', () => {
  it('returns the contract shape, with an assumed-sales note without a courier', async () => {
    const { service, repository } = setup();
    const res = await service.read('s1', query());
    expect(res).toMatchObject({ currency: 'EGP', recordingSince: '2025-01-01T00:00:00.000Z', courier: { connected: false, note: 'Sales are assumed at order creation.' }, pagination: { page: 1, limit: 20, total: 1 } });
    expect(res.items[0]).toMatchObject({ id: 'c1', productTitle: 'Tee', variantTitle: null, windowDays: 18, verdict: 'WORSE', changePercent: -20, change: { profitPerDay: -50, profitTotal: -900 } });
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
    const orders = [row('2026-02-01', 90, 2), row('2026-02-02', 90, 2), row('2026-03-01', 100, 2), row('2026-03-02', 100, 2)];
    const { service } = setup({ recordingSince: new Date('2026-03-20T00:00:00Z'), orders });
    const all = await service.read('s1', query());
    expect(all.pagination.total).toBe(2);
    expect(all.items.map((i) => [i.source, i.changedOn])).toEqual([['SHOPIFY', '2026-04-01'], ['ORDERS', '2026-03-01']]);
    const second = await service.read('s1', query({ page: 2, limit: 1 }));
    expect(second.items.map((i) => i.source)).toEqual(['ORDERS']);
    expect((await service.read('s1', query({ page: 3, limit: 1 }))).items).toEqual([]);
    // A change on or after the day recording started is never taken from orders.
    const late = setup({ recordingSince: new Date('2026-03-01T00:00:00Z'), orders, changes: [] });
    expect((await late.service.read('s1', query())).items).toEqual([]);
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
