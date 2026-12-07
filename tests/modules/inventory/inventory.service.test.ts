import { describe, expect, it, vi } from 'vitest';

import { InventoryService } from '../../../src/modules/inventory/inventory.service.js';

const storeId = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-03-10T10:00:00.000Z');
const row = (over: Record<string, unknown> = {}) => ({ inventoryItemId: 'ii1', variantId: 'v1', productId: 'p1', productTitle: 'Shirt', productStatus: 'ACTIVE', variantTitle: 'M', displayName: 'Shirt M', sku: 'S-M', tracked: true, countedLevels: 1, ...over });
const level = (locationId: string, locationName: string, over: Record<string, unknown> = {}) => ({ locationId, locationName, available: 10, onHand: 12, committed: 2, incoming: 0, updatedAt: new Date('2026-03-09T00:00:00Z'), ...over });

const build = (over: Record<string, unknown> = {}) => {
  const repository = {
    storeSettings: vi.fn().mockResolvedValue({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }),
    locations: vi.fn().mockResolvedValue([
      { id: 'web', name: 'Warehouse', isActive: true, deletedAt: null, fulfillsOnlineOrders: true, countsTowardStock: null },
      { id: 'pos', name: 'Shop', isActive: true, deletedAt: null, fulfillsOnlineOrders: false, countsTowardStock: null },
    ]),
    setLocationSetting: vi.fn().mockResolvedValue(true),
    stateCounts: vi.fn().mockResolvedValue({ KNOWN: 3, UNTRACKED: 1, NO_COUNTED_LOCATION: 2 }),
    knownTotals: vi.fn().mockResolvedValue({ variants: 3, available: 30, onHand: 36, committed: 6, incoming: 0, oversold: 1 }),
    page: vi.fn().mockResolvedValue({ total: 2, items: [row(), row({ inventoryItemId: 'ii2', variantId: 'v2', tracked: false })] }),
    levels: vi.fn().mockResolvedValue(new Map([['ii1', [level('web', 'Warehouse'), level('pos', 'Shop', { available: 5, onHand: 5, committed: 0 })]], ['ii2', [level('web', 'Warehouse')]]])),
    snapshots: vi.fn().mockResolvedValue([{ locationId: 'web', observedAt: new Date('2026-03-08T10:00:00Z'), available: 10, onHand: 12, committed: 2, incoming: 0 }]),
    ...over,
  };
  return { service: new InventoryService(repository as never, () => NOW), repository };
};

describe('Inventory service (AHM-196)', () => {
  it('lists stock over counted locations with the breakdown, and leaves untracked variants Unknown', async () => {
    const { service, repository } = build();
    const res = await service.list(storeId, {});
    expect(repository.page).toHaveBeenCalledWith(expect.objectContaining({ countedIds: ['web'], sort: 'title', page: 1, limit: 25 }));
    expect(res.summary).toMatchObject({ variants: 6, byState: { KNOWN: 3, UNTRACKED: 1, NO_COUNTED_LOCATION: 2 }, known: { available: 30, oversoldVariants: 1 }, locationsNeedingReview: 0 });
    const [first, untracked] = res.items;
    expect(first!.stock).toMatchObject({ state: 'KNOWN', counted: { available: 10, onHand: 12 }, excluded: { available: 5 } });
    expect(first!.byLocation.map((l) => [l.name, l.counted])).toEqual([['Warehouse', true], ['Shop', false]]);
    expect(untracked!.stock).toMatchObject({ state: 'UNTRACKED', counted: null });
    expect(untracked!.byLocation).toEqual([]);
    expect(res.locations.map((l) => [l.name, l.counts, l.source])).toEqual([['Warehouse', true, 'SHOPIFY'], ['Shop', false, 'SHOPIFY']]);
  });

  it('rejects bad list input', async () => {
    const { service } = build();
    for (const bad of [{ limit: 0 }, { limit: 101 }, { page: 0 }, { state: 'X' }, { sort: 'x' }]) await expect(service.list(storeId, bad as never)).rejects.toThrow();
  });

  it('returns one variant with the daily history, and 404 for an unknown one', async () => {
    const { service, repository } = build();
    const res = await service.detail(storeId, 'v1', { days: 4 });
    expect(res.range).toMatchObject({ from: '2026-03-07', to: '2026-03-10', days: 4 });
    expect(res.history.state).toBe('AVAILABLE');
    expect(res.history.days.map((d) => [d.date, d.available])).toEqual([['2026-03-07', null], ['2026-03-08', 10], ['2026-03-09', 10], ['2026-03-10', 10]]);
    expect(repository.page).toHaveBeenCalledWith(expect.objectContaining({ variantId: 'v1', limit: 1 }));
    const missing = build({ page: vi.fn().mockResolvedValue({ total: 0, items: [] }) });
    await expect(missing.service.detail(storeId, 'nope', {})).rejects.toMatchObject({ code: 'INVENTORY_VARIANT_NOT_FOUND', statusCode: 404 });
  });

  it('gives an untracked variant no history', async () => {
    const { service, repository } = build({ page: vi.fn().mockResolvedValue({ total: 1, items: [row({ tracked: false })] }) });
    const res = await service.detail(storeId, 'v1', {});
    expect(res.history).toMatchObject({ state: 'UNTRACKED', days: [] });
    expect(repository.snapshots).not.toHaveBeenCalled();
  });

  it('sets a location, resets it with null, and 404s a location of another store', async () => {
    const { service, repository } = build();
    await service.setLocation(storeId, 'pos', true);
    expect(repository.setLocationSetting).toHaveBeenCalledWith(storeId, 'pos', true);
    await service.setLocation(storeId, 'pos', null);
    expect(repository.setLocationSetting).toHaveBeenLastCalledWith(storeId, 'pos', null);
    const none = build({ setLocationSetting: vi.fn().mockResolvedValue(false) });
    await expect(none.service.setLocation(storeId, 'other', true)).rejects.toMatchObject({ code: 'INVENTORY_LOCATION_NOT_FOUND', statusCode: 404 });
  });
});
