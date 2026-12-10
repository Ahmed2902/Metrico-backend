import { describe, expect, it, vi } from 'vitest';

import { CourierOutcomesService } from '../../../src/modules/shipments/courier-outcomes.service.js';

const NOW = new Date('2026-03-10T10:00:00Z');
const shipment = { kind: 'FORWARD' as const, status: 'DELIVERED' as const, statusOccurredAt: NOW, everDelivered: true, deliveredAt: NOW, codAmount: 100, currencyCode: 'EGP' };
const row = (id: string, createdAt: string, shipments: unknown[], regionKey: string | null = 'EG-ALX') => ({
  orderId: id, orderCreatedAt: new Date(createdAt), regionKey, regionName: null, products: [], shipments,
});

describe('courier outcomes service', () => {
  it('orders from before the courier was connected are not "no shipment", and region keys get names', async () => {
    const repository = {
      storeInfo: vi.fn().mockResolvedValue({ id: 's', ianaTimezone: 'Africa/Cairo' }),
      courierConnectedSince: vi.fn().mockResolvedValue(new Date('2026-03-05T00:00:00Z')),
      orders: vi.fn().mockResolvedValue({
        truncated: false,
        orders: [row('old', '2026-03-01T10:00:00Z', []), row('new', '2026-03-08T10:00:00Z', []), row('shipped', '2026-03-02T10:00:00Z', [shipment])],
      }),
      unmatchedShipments: vi.fn().mockResolvedValue(2),
    };
    const out = await new CourierOutcomesService(repository, () => NOW).read('s', { days: 30 });
    expect(out.funnel.NO_SHIPMENT).toBe(1);
    expect(out.orders).toBe(2);
    expect(out.unmatchedShipments).toBe(2);
    expect(out.byRegion[0]).toMatchObject({ key: 'EG-ALX', label: 'Alexandria' });
    expect(out.range.timezone).toBe('Africa/Cairo');
  });

  it('404s an unknown store', async () => {
    const repository = { storeInfo: vi.fn().mockResolvedValue(null), courierConnectedSince: vi.fn(), orders: vi.fn(), unmatchedShipments: vi.fn() };
    await expect(new CourierOutcomesService(repository, () => NOW).read('s', { days: 7 })).rejects.toMatchObject({ statusCode: 404 });
  });
});
