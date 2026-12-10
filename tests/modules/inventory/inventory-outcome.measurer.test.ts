import { describe, expect, it, vi } from 'vitest';

import { createInventoryOutcomeMeasurer } from '../../../src/modules/inventory/inventory-outcome.measurer.js';

const reader = (stock: { observed: number; empty: number }, units = 31) => ({
  timezone: vi.fn(async () => 'Africa/Cairo'),
  unitsSold: vi.fn(async () => units),
  stockDays: vi.fn(async () => stock),
});
const input = { storeId: 's', action: 'RESTOCK' as const, window: { from: '2026-12-11', to: '2026-12-17' }, doneOn: '2026-12-10', now: new Date() };

describe('inventory outcome measurer', () => {
  it('reads units sold and the days the variant had nothing available', async () => {
    const r = reader({ observed: 7, empty: 2 });
    const snapshot = await createInventoryOutcomeMeasurer(r).snapshot({ ...input, target: { type: 'VARIANT', id: 'v1', name: 'Blue shirt' } });
    expect(snapshot.values).toEqual({ unitsSold: 31, daysObserved: 7, stockOutDays: 2 });
    // The window is the store's own days: 11 Dec 00:00 Cairo (UTC+2) to 17 Dec 23:59:59.999 Cairo.
    expect(r.unitsSold.mock.calls[0]![2]).toEqual(new Date('2026-12-10T22:00:00.000Z'));
    expect(r.unitsSold.mock.calls[0]![3]).toEqual(new Date('2026-12-17T21:59:59.999Z'));
  });

  it('does not call it zero stock-out days when no day was captured', async () => {
    const snapshot = await createInventoryOutcomeMeasurer(reader({ observed: 0, empty: 0 })).snapshot({ ...input, target: { type: 'VARIANT', id: 'v1', name: 'Blue shirt' } });
    expect(snapshot.values).toMatchObject({ daysObserved: 0, stockOutDays: null });
  });

  it('does not measure a restock that is not on one variant', async () => {
    const snapshot = await createInventoryOutcomeMeasurer(reader({ observed: 7, empty: 0 })).snapshot({ ...input, target: { type: 'PRODUCT', id: 'p1', name: 'Shirt' } });
    expect(snapshot.values).toEqual({});
    expect(snapshot.caveats[0]).toContain('cannot be measured');
  });
});
