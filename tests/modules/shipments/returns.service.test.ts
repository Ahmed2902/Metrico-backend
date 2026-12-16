import { describe, expect, it } from 'vitest';

import type { ReturnsStore } from '../../../src/modules/shipments/returns.repository.js';
import { ReturnsService } from '../../../src/modules/shipments/returns.service.js';

const store = (connected: boolean): ReturnsStore => ({
  store: async () => ({ ianaTimezone: 'Africa/Cairo', currencyCode: 'EGP' }),
  courierConnected: async () => connected,
  closed: async () => [
    { date: '2026-12-10', status: 'DELIVERED', city: 'Cairo', reasonText: null, sendFee: 60, returnFee: null },
    { date: '2026-12-11', status: 'RETURNED', city: 'Cairo', reasonText: 'Customer not answering', sendFee: 60, returnFee: 40 },
  ],
});

describe('ReturnsService', () => {
  it('says to connect a courier instead of reporting zero returns', async () => {
    const out = await new ReturnsService(store(false), () => new Date('2026-12-16T10:00:00Z')).read('s1', { days: 30 });
    expect(out).toEqual({ courierConnected: false, note: 'Connect a courier to see why parcels come back.' });
  });

  it('reads the return rate and a known cost when both fees exist', async () => {
    const out = await new ReturnsService(store(true), () => new Date('2026-12-16T10:00:00Z')).read('s1', { days: 30 });
    expect(out.courierConnected).toBe(true);
    if (out.courierConnected) {
      expect(out.returned).toBe(1);
      expect(out.cost.total).not.toBeUndefined();
      expect(JSON.stringify(out)).not.toContain('Customer not answering');
    }
  });
});
