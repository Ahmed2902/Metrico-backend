import { describe, expect, it } from 'vitest';

import { factRowsForOrder } from '../../../src/modules/costs/order-line-economics.service.js';

const at = new Date('2026-03-05T12:00:00.000Z');
const computedAt = new Date('2026-03-06T00:00:00.000Z');
const line = (cogs: { status: 'KNOWN' | 'UNKNOWN'; net: number | null }, revenueNet: number | null) => ({
  lineId: 'line-1',
  productId: 'product-1',
  variantId: 'variant-1',
  units: { sold: 3, refunded: 1, restocked: 1, cancelledBeforeFulfilment: 0, courierReturned: 0, net: 2 },
  revenue: { status: revenueNet === null ? 'UNKNOWN' : 'KNOWN', net: revenueNet },
  cogs: { ...cogs, reversedUnits: 1 },
});
const item = (amount: number | null, category = 'COGS') => ({ category, amount });

function economics(lineValue: ReturnType<typeof line>, items: Array<{ category: string; amount: number | null }>) {
  return {
    order: { id: 'order-1', shopifyCreatedAt: at },
    view: { currency: 'EGP', economics: { lines: [lineValue] } },
    resolvedCosts: { lines: [{ lineId: 'line-1', items }] },
  } as never;
}

describe('factRowsForOrder (AHM-241)', () => {
  it('carries the line net revenue and unit cost net of reversals', () => {
    const [row] = factRowsForOrder('store-1', economics(line({ status: 'KNOWN', net: 100 }, 360), []), computedAt);
    expect(row).toMatchObject({ storeId: 'store-1', orderId: 'order-1', orderLineItemId: 'line-1', unitsSold: 3, unitsRefunded: 1, unitsReversed: 1, revenueNet: 360, cogsNet: 100, currency: 'EGP', orderedAt: at, computedAt });
  });

  it('adds custom COGS items of the line, and ignores other cost categories', () => {
    const [row] = factRowsForOrder('store-1', economics(line({ status: 'KNOWN', net: 100 }, 360), [item(10), item(5), item(99, 'SHIPPING')]), computedAt);
    expect(row!.cogsNet).toBe(115);
  });

  it('is Unknown when the unit cost is Unknown', () => {
    const [row] = factRowsForOrder('store-1', economics(line({ status: 'UNKNOWN', net: null }, 360), []), computedAt);
    expect(row!.cogsNet).toBeNull();
  });

  it('is Unknown when one custom COGS item is Unknown, even with a known unit cost', () => {
    const [row] = factRowsForOrder('store-1', economics(line({ status: 'KNOWN', net: 100 }, 360), [item(10), item(null)]), computedAt);
    expect(row!.cogsNet).toBeNull();
  });

  it('keeps Unknown revenue as null, never zero', () => {
    const [row] = factRowsForOrder('store-1', economics(line({ status: 'KNOWN', net: 100 }, null), []), computedAt);
    expect(row!.revenueNet).toBeNull();
  });
});
