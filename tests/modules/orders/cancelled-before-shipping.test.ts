import { describe, expect, it } from 'vitest';

import { cancelledBreakdown, normaliseCancelReason } from '../../../src/modules/orders/cancelled-before-shipping.js';
import { CancelledBeforeShippingService } from '../../../src/modules/orders/cancelled-before-shipping.service.js';

describe('cancelled before shipping (AHM-308)', () => {
  it('maps Shopify reasons, unknown values to Other and a missing one to its own bucket', () => {
    expect(normaliseCancelReason('INVENTORY')).toBe('INVENTORY');
    expect(normaliseCancelReason('inventory')).toBe('INVENTORY');
    expect(normaliseCancelReason('SOMETHING_NEW')).toBe('OTHER');
    expect(normaliseCancelReason(null)).toBe('NO_REASON');
    expect(normaliseCancelReason('')).toBe('NO_REASON');
  });

  it('counts, rates and splits by reason, with shares adding to 100 and a comparison', () => {
    const out = cancelledBreakdown(
      { orders: 100, cancelled: [{ reason: 'CUSTOMER', count: 3 }, { reason: 'INVENTORY', count: 1 }, { reason: null, count: 1 }, { reason: 'WEIRD', count: 1 }] },
      { orders: 80, cancelled: [{ reason: 'CUSTOMER', count: 2 }] },
    );
    expect(out.cancelled).toBe(6);
    expect(out.cancelRate).toBe(0.06);
    expect(out.previous).toEqual({ orders: 80, cancelled: 2, cancelRate: 0.025 });
    expect(out.change).toEqual({ points: 3.5 });
    expect(out.reasons.reduce((s, r) => s + (r.sharePercent ?? 0), 0)).toBeCloseTo(100, 0);
    expect(out.reasons.find((r) => r.reason === 'OTHER')?.count).toBe(1);
  });

  it('has no rate, not 0%, when there were no orders', () => {
    const out = cancelledBreakdown({ orders: 0, cancelled: [] }, null);
    expect(out.cancelRate).toBeNull();
    expect(out.change).toBeNull();
    expect(out.reasons).toEqual([]);
  });

  it('reads both windows through the repository', async () => {
    const calls: Date[] = [];
    const service = new CancelledBeforeShippingService(
      { store: async () => ({ ianaTimezone: 'Africa/Cairo' }), period: async (_s, from) => { calls.push(from); return { orders: 10, cancelled: [{ reason: 'DECLINED', count: 1 }] }; } },
      () => new Date('2026-12-16T10:00:00Z'),
    );
    const out = await service.read('s1', { days: 7 });
    expect(calls).toHaveLength(2);
    expect(out.cancelled).toBe(1);
    expect(out.reasons[0]?.reason).toBe('DECLINED');
  });
});
