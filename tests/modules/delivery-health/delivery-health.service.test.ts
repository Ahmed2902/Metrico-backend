import { describe, expect, it, vi } from 'vitest';

import { DeliveryHealthService } from '../../../src/modules/delivery-health/delivery-health.service.js';
import { createDeliveryHealthFindingSource } from '../../../src/modules/delivery-health/delivery-health.source.js';
import type { DeliveryRow } from '../../../src/modules/delivery-health/delivery-health.model.js';

const storeId = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-03-10T10:00:00.000Z');
const ids = () => ({ clickId: 0, browserId: 0, email: 0, phone: 0, externalId: 0, userAgent: 0, ip: 0 });
const row = (over: Partial<DeliveryRow>): DeliveryRow => ({ day: '2026-03-09', provider: 'META', eventName: 'PURCHASE', status: 'DELIVERED', reasonCode: null, count: 1, late: 0, overdue: 0, measured: 0, identifiers: ids(), ...over });
const repo = (over: Record<string, unknown> = {}) => ({
  storeSettings: vi.fn().mockResolvedValue({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }),
  deliveryRows: vi.fn().mockResolvedValue([]),
  orderGap: vi.fn().mockResolvedValue([]),
  destinations: vi.fn().mockResolvedValue([{ provider: 'META', active: 1, mode: 'LIVE' }, { provider: 'TIKTOK', active: 0, mode: null }, { provider: 'GOOGLE_ADS', active: 1, mode: 'SHADOW' }]),
  ...over,
});
const service = (r = repo()) => ({ r, s: new DeliveryHealthService(r as never, () => NOW) });

describe('Delivery health read', () => {
  it('defaults to the last 7 days with the 7 before, labels Google as Beta, and reports provider states', async () => {
    const { s, r } = service();
    const res = await s.read(storeId, {});
    expect(res.range).toMatchObject({ from: '2026-03-04', to: '2026-03-10', days: 7, timezone: 'Africa/Cairo' });
    expect(res.previous!.range).toEqual({ from: '2026-02-25', to: '2026-03-03' });
    expect(res.providers.map((p) => [p.provider, p.displayLabel, p.state])).toEqual([['META', 'Meta', 'LIVE'], ['TIKTOK', 'TikTok', 'NO_DESTINATION'], ['GOOGLE_ADS', 'Google Ads (Beta)', 'SHADOW']]);
    // Current and previous periods are each read once.
    expect(r.deliveryRows).toHaveBeenCalledTimes(2);
    expect(res.lateAfterHours).toBe(24);
  });

  it('builds a daily series over the whole range from the rows', async () => {
    const { s } = service(repo({ deliveryRows: vi.fn().mockResolvedValue([row({ day: '2026-03-09', count: 4 })]) }));
    const res = await s.read(storeId, { days: 3, compare: 'false' });
    const meta = res.providers[0]!;
    expect(res.previous).toBeNull();
    expect(meta.series.filter((p) => p.eventName === 'PURCHASE').map((p) => [p.date, p.accepted])).toEqual([['2026-03-08', 0], ['2026-03-09', 4], ['2026-03-10', 0]]);
  });

  it('filters to one provider and passes the store timezone to the query', async () => {
    const { s, r } = service();
    const res = await s.read(storeId, { provider: 'TIKTOK', compare: 'false' });
    expect(res.providers.map((p) => p.provider)).toEqual(['TIKTOK']);
    expect(r.deliveryRows).toHaveBeenCalledWith(storeId, expect.any(Date), expect.any(Date), 'Africa/Cairo', NOW);
  });

  it('matches the previous-period purchases to the same providers', async () => {
    const orderGap = vi.fn().mockResolvedValueOnce([{ provider: 'META', orders: 10, accepted: 10, waiting: 0, failed: 0, excluded: 0, notQueued: 0 }]).mockResolvedValueOnce([{ provider: 'META', orders: 20, accepted: 15, waiting: 0, failed: 0, excluded: 0, notQueued: 5 }]);
    const { s } = service(repo({ orderGap }));
    const res = await s.read(storeId, {});
    expect(res.providers[0]!.purchaseGap.shopifyOrders).toBe(10);
    expect(res.previous!.providers[0]).toMatchObject({ provider: 'META', purchaseGap: { shopifyOrders: 20, notQueued: 5 } });
  });

  it('rejects bad ranges and an unknown store', async () => {
    const { s } = service();
    await expect(s.read(storeId, { from: '2026-03-10', to: '2026-03-01' })).rejects.toMatchObject({ code: 'DELIVERY_HEALTH_BAD_RANGE' });
    await expect(s.read(storeId, { from: '2026-01-01', to: '2026-06-01' })).rejects.toMatchObject({ code: 'DELIVERY_HEALTH_BAD_RANGE' });
    await expect(s.read(storeId, { from: '2026-03-01' })).rejects.toThrow();
    await expect(s.read(storeId, { days: 0 })).rejects.toThrow();
    const none = service(repo({ storeSettings: vi.fn().mockResolvedValue(null) }));
    await expect(none.s.read(storeId, {})).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('Delivery finding source', () => {
  it('raises findings from the same read, and reads 7 days with comparison', async () => {
    const read = vi.fn().mockResolvedValue({
      range: { from: '2026-03-04', to: '2026-03-10' },
      previous: { range: { from: '2026-02-25', to: '2026-03-03' }, providers: [] },
      providers: [{
        provider: 'META', displayLabel: 'Meta', state: 'LIVE',
        purchases: { accepted: 0, failed: 0, failedByReason: {}, inFlight: 0, skipped: 0, skippedByReason: {}, late: 0, overdue: 0, finished: 0, acceptanceRate: null, failureRate: null },
        purchaseGap: { state: 'KNOWN', shopifyOrders: 9, accepted: 0, waiting: 0, failed: 0, excluded: 0, notQueued: 9, gapRate: 1, unexplainedGapRate: 1 },
      }],
    });
    const drafts = await createDeliveryHealthFindingSource({ health: { read } as never })(storeId, NOW);
    expect(read).toHaveBeenCalledWith(storeId, { days: 7, compare: 'true' });
    expect(drafts.map((d) => d.ruleId)).toEqual(['delivery_platform_no_purchases']);
  });

  it('lets a failed read throw, so the last good findings stay', async () => {
    const source = createDeliveryHealthFindingSource({ health: { read: vi.fn().mockRejectedValue(new Error('db down')) } as never });
    await expect(source(storeId, NOW)).rejects.toThrow('db down');
  });
});
