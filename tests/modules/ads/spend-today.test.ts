import { describe, expect, it, vi } from 'vitest';

import { SpendTodayService } from '../../../src/modules/ads/spend-today.service.js';

const NOW = new Date('2026-12-23T12:00:00Z');
const item = (id: string, spend: number | null, over: { currency?: string; conversions?: number | null } = {}) => ({ currency: over.currency ?? 'EGP', entity: { id, providerEntityId: `p-${id}`, name: id, account: { provider: 'META' } }, current: { spend, providerRoas: null, providerConversions: over.conversions ?? null } });
function setup(items: unknown[], over: { orders?: number; evidence?: number; cpa?: number | null; credited?: number | null; returned?: number; convert?: ConstructorParameters<typeof SpendTodayService>[3] } = {}) {
  const list = vi.fn(async (_s: string, _k: string, q: { page: number }) => ({ items: q.page === 1 ? items : [], pagination: { total: items.length } }));
  const forEntities = vi.fn(async (_s: string, _k: string, entities: Array<{ id: string }>) => new Map(entities.map((e) => [e.id, { breakEven: { cpa: over.cpa === undefined ? 100 : over.cpa }, attributed: { orders: over.credited ?? null, returnedOrders: over.returned ?? 0 } }])));
  const service = new SpendTodayService({ list } as never, { forEntities } as never, { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }), firstPartyResults: async () => ({ rows: [], totalOrders: over.orders ?? 0, ordersWithEvidence: over.evidence ?? 0 }) } as never, over.convert ?? (async (items) => [...items]));
  return { service, list, forEntities };
}

describe('spend today with no orders', () => {
  it('reads today only, in the store currency', async () => {
    const { service, list } = setup([item('a', 250), item('usd', 90, { currency: 'USD' }), item('idle', 0)]);
    expect(await service.read('s', NOW)).toMatchObject({ date: '2026-12-23', totalSpend: 250, withoutOrders: [{ id: 'a', spend: 250, breakEvenCpa: 100 }] });
    expect(list.mock.calls[0]![2]).toMatchObject({ from: '2026-12-23', to: '2026-12-23' });
  });
  it('counts a campaign in another currency once its spend is converted', async () => {
    const convert = async (items: readonly unknown[]) => (items as Array<ReturnType<typeof item>>).map((i) => (i.currency === 'USD' ? { ...i, currency: 'EGP', current: { ...i.current, spend: 4500 }, accountSpend: { current: 90, comparison: null } } : i));
    const { service, forEntities } = setup([item('a', 250), item('usd', 90, { currency: 'USD' })], { convert: convert as never });
    expect(await service.read('s', NOW)).toMatchObject({ totalSpend: 4750 });
    expect(forEntities.mock.calls[0]![2]).toContainEqual(expect.objectContaining({ id: 'usd', spend: 4500, accountSpend: 90 }));
  });
  it('is unknown, not zero, before today’s first sync', async () => {
    expect(await setup([item('a', null)]).service.read('s', NOW)).toMatchObject({ totalSpend: null, withoutOrders: [] });
  });
  it('claims nothing when today’s orders could not be traced', async () => {
    expect((await setup([item('a', 250)], { orders: 4, evidence: 0 }).service.read('s', NOW)).withoutOrders).toEqual([]);
    expect((await setup([item('a', 250)], { orders: 4, evidence: 3 }).service.read('s', NOW)).withoutOrders).toHaveLength(1);
  });
  it('leaves out campaigns with an order from either side, or no known break-even', async () => {
    expect((await setup([item('a', 250, { conversions: 1 })]).service.read('s', NOW)).withoutOrders).toEqual([]);
    expect((await setup([item('a', 250)], { credited: 1 }).service.read('s', NOW)).withoutOrders).toEqual([]);
    expect((await setup([item('a', 250)], { credited: 0, returned: 1 }).service.read('s', NOW)).withoutOrders).toEqual([]);
    expect((await setup([item('a', 250)], { cpa: null }).service.read('s', NOW)).withoutOrders).toEqual([]);
  });
});
