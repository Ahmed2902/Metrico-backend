import { describe, expect, it } from 'vitest';

import { needsAttention, unfulfilledCheck } from '../../../src/modules/orders/needs-attention.js';
import { NeedsAttentionService } from '../../../src/modules/orders/needs-attention.service.js';

const NOW = new Date('2026-12-16T12:00:00Z');

describe('needs attention (AHM-314)', () => {
  it('counts unfulfilled orders and lists order numbers only, with an admin link', () => {
    const check = unfulfilledCheck({ orders: [{ name: '#1001', hoursOpen: 50 }, { name: '#1002', hoursOpen: 30 }], total: 2, hours: 24, shopDomain: 'demo.myshopify.com' });
    expect(check).toMatchObject({ count: 2, hours: 24, oldestHoursOpen: 50, orderNumbers: ['#1001', '#1002'] });
    expect(check.adminUrl).toBe('https://demo.myshopify.com/admin/orders?query=fulfillment_status%3Aunfulfilled%20status%3Aopen');
    expect(JSON.stringify(check)).not.toMatch(/email|phone|address|customer/i);
  });

  it('hides when empty and keeps an unanswerable check as unavailable, not zero', () => {
    const empty = needsAttention([unfulfilledCheck({ orders: [], total: 0, hours: 24, shopDomain: 'd.myshopify.com' }), { key: 'RISKY_ORDERS', state: 'NOT_AVAILABLE', reason: 'not synced' }]);
    expect(empty.empty).toBe(true);
    expect(empty.items).toEqual([]);
    expect(empty.checks.find((c) => c.key === 'RISKY_ORDERS')).toMatchObject({ state: 'NOT_AVAILABLE' });
  });

  it('applies the Brain threshold on the next read, defaulting to 24 hours', async () => {
    const asked: number[] = [];
    const repository = { store: async () => ({ myshopifyDomain: 'd.myshopify.com' }), unfulfilled: async (_s: string, before: Date) => { asked.push(NOW.getTime() - before.getTime()); return { total: 1, orders: [{ name: '#7', hoursOpen: 100 }] }; } };
    const brain = (hours: number | null) => ({ read: async () => ({ sections: { GOALS: { value: { unfulfilledAfterHours: hours } } } }) as never });
    const withDefault = await new NeedsAttentionService(repository, brain(null), () => NOW).read('s');
    const withSetting = await new NeedsAttentionService(repository, brain(6), () => NOW).read('s');
    expect(asked).toEqual([24 * 3_600_000, 6 * 3_600_000]);
    expect(withDefault.items[0]).toMatchObject({ hours: 24 });
    expect(withSetting.items[0]).toMatchObject({ hours: 6 });
  });
});
