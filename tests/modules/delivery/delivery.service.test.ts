import { describe, expect, it, vi } from 'vitest';

import {
  COURIER_ONLY_METRICS,
  DeliveryService,
  groupFulfilment,
  groupRefunds,
} from '../../../src/modules/delivery/delivery.service.js';

function setup(mode: 'none' | 'bosta') {
  const repository = {
    storeSettings: vi.fn(async () => ({ ianaTimezone: 'Africa/Cairo' })),
    shopifyOrderCounts: vi.fn(async () => ({
      cancelled: 2,
      fulfilment: [
        { status: 'FULFILLED', orders: 10 },
        { status: 'UNFULFILLED', orders: 4 },
        { status: 'PARTIALLY_FULFILLED', orders: 1 },
        { status: 'ON_HOLD', orders: 1 },
        { status: null, orders: 3 },
      ],
      financial: [
        { status: 'PAID', orders: 12 },
        { status: 'REFUNDED', orders: 2 },
        { status: 'PARTIALLY_REFUNDED', orders: 1 },
      ],
    })),
  };
  const service = new DeliveryService(repository as never, { get: async () => mode }, () => new Date('2026-12-05T10:00:00Z'));
  return { service, repository };
}

describe('DeliveryService.overview', () => {
  it('counts orders from Shopify alone', async () => {
    const result = await setup('none').service.overview('s1', { days: 30 });
    expect(result.shopify).toMatchObject({
      orders: 21,
      fulfilled: 10,
      unfulfilled: 4,
      partiallyFulfilled: 1,
      other: 1,
      unknown: 3,
      cancelled: 2,
      refunded: 2,
      partiallyRefunded: 1,
    });
    expect(result.range.timezone).toBe('Africa/Cairo');
  });

  it('never returns a number for a courier-only metric when no courier is connected', async () => {
    const { courier, courierMode } = await setup('none').service.overview('s1', { days: 30 });
    expect(courierMode).toBe('none');
    for (const name of COURIER_ONLY_METRICS) {
      expect(courier[name]).toEqual({ state: 'NEEDS_COURIER', message: 'Connect a courier to see this' });
      expect(JSON.stringify(courier[name])).not.toMatch(/"value"/);
    }
  });

  it('says courier data is pending, not zero, when Bosta is connected but the metric is not computed yet', async () => {
    const { courier, courierMode } = await setup('bosta').service.overview('s1', { days: 30 });
    expect(courierMode).toBe('bosta');
    expect(courier.deliveryRate.state).toBe('COURIER_DATA_PENDING');
  });

  it('never reports time to fulfil as 0 while fulfilment times are not collected', async () => {
    const { shopify } = await setup('none').service.overview('s1', { days: 30 });
    expect(shopify.timeToFulfil.state).toBe('DATA_NOT_SYNCED');
  });

  it('404s for an unknown store', async () => {
    const { service, repository } = setup('none');
    repository.storeSettings.mockResolvedValueOnce(null as never);
    await expect(service.overview('nope', { days: 7 })).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('grouping', () => {
  it('keeps statuses it does not recognise as other, case-insensitively', () => {
    expect(groupFulfilment([{ status: 'fulfilled', orders: 1 }, { status: 'RESTOCKED', orders: 2 }])).toMatchObject({ fulfilled: 1, other: 2 });
  });
  it('only counts refund statuses', () => {
    expect(groupRefunds([{ status: 'PAID', orders: 5 }, { status: 'REFUNDED', orders: 1 }])).toEqual({ refunded: 1, partiallyRefunded: 0 });
  });
});
