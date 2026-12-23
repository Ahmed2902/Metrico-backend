import { describe, expect, it } from 'vitest';

import { summariseRefusals } from '../../../src/modules/shipments/refusals-today.js';

const TZ = 'Africa/Cairo';
const event = (shipmentId: string, at: string, reason: string | null = 'Customer refused') => ({ shipmentId, occurredAt: new Date(at), reason });

describe('refusals today', () => {
  it('counts a parcel once a day and only real refusals', () => {
    const events = [event('a', '2026-12-23T08:00:00Z'), event('a', '2026-12-23T09:00:00Z'), event('b', '2026-12-23T09:00:00Z'), event('c', '2026-12-23T09:00:00Z', 'Customer not answering'), event('d', '2026-12-23T09:00:00Z', null), event('e', '2026-12-20T09:00:00Z')];
    expect(summariseRefusals(events, new Date('2026-12-13T09:00:00Z'), '2026-12-23', TZ)).toEqual({ today: 2, dailyAverage: 0.1, averageOverDays: 10 });
  });
  it('uses the store’s day', () => {
    expect(summariseRefusals([event('a', '2026-12-22T22:30:00Z')], null, '2026-12-23', TZ).today).toBe(1);
  });
  it('has no average before a week of history', () => {
    expect(summariseRefusals([], new Date('2026-12-20T09:00:00Z'), '2026-12-23', TZ).dailyAverage).toBeNull();
    expect(summariseRefusals([], null, '2026-12-23', TZ).dailyAverage).toBeNull();
  });
});
