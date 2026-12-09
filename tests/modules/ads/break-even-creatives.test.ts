import { describe, expect, it } from 'vitest';

import { BreakEvenService } from '../../../src/modules/ads/break-even.service.js';
import type { AttributedResultRow, BreakEvenRepository } from '../../../src/modules/ads/break-even.repository.js';

const stores = { storeSettings: async () => ({ id: 's', currencyCode: 'USD', ianaTimezone: 'UTC' }) } as never;
const window = { from: '2026-12-02', to: '2026-12-08' };
const row = (over: Partial<AttributedResultRow>): AttributedResultRow => ({ provider: 'TIKTOK', campaignExternalId: 'c', adGroupExternalId: 'g', adExternalId: 'a1', orders: 0, creditedOrders: 0, returnedOrders: 0, movingOrders: 0, orderValue: 0, netRevenue: null, ordersWithNetRevenue: 0, ...over }) as AttributedResultRow;
const service = (repository: Partial<BreakEvenRepository>) => new BreakEvenService(repository as BreakEvenRepository, stores);

describe('BreakEvenService.adProducts (AHM-263)', () => {
  it('lists the confirmed products of each ad and leaves an ad with no mapping out', async () => {
    const result = await service({
      entityAdLinks: async () => [
        { entityId: 'camp', adId: 'ad-1', spend: 10, hasSpendRows: true, productId: 'p1' },
        { entityId: 'camp', adId: 'ad-1', spend: 10, hasSpendRows: true, productId: 'p2' },
        { entityId: 'camp', adId: 'ad-1', spend: 10, hasSpendRows: true, productId: 'p1' },
        { entityId: 'camp', adId: 'ad-2', spend: 5, hasSpendRows: true, productId: null },
      ],
    }).adProducts('s', ['camp'], window);
    expect([...result.entries()]).toEqual([['ad-1', ['p1', 'p2']]]);
  });

  it('reads nothing when there are no campaigns', async () => {
    expect((await service({}).adProducts('s', [], window)).size).toBe(0);
  });
});

describe('BreakEvenService.creditedOrdersByAd (AHM-263)', () => {
  it('counts the orders that stayed sales by channel and platform ad id, and leaves returned parcels out', async () => {
    const result = await service({
      attributedResults: async () => [
        row({ adExternalId: 'a1', orders: 5, creditedOrders: 6, returnedOrders: 1 }),
        row({ adExternalId: 'a1', adGroupExternalId: 'g2', orders: 2, creditedOrders: 2 }),
        row({ provider: 'META', adExternalId: 'a1', orders: 4, creditedOrders: 4 }),
        row({ adExternalId: null, orders: 3, creditedOrders: 3 }),
      ],
    }).creditedOrdersByAd('s', window);
    expect(result?.get('TIKTOK:a1')).toBe(7);
    expect(result?.get('META:a1')).toBe(4);
    expect(result?.size).toBe(2);
  });

  it('is Unknown, not zero, when the pixel credited no paid order at all', async () => {
    expect(await service({ attributedResults: async () => [] }).creditedOrdersByAd('s', window)).toBeNull();
  });
});
