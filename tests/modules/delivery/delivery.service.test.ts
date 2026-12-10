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
  const outcomes = {
    read: vi.fn(async () => ({
      deliveryRate: { state: 'AVAILABLE', value: 0.8, of: 10 },
      returnToOriginRate: { state: 'AVAILABLE', value: 0.1, of: 10 },
      averageDeliveryDays: { state: 'AVAILABLE', value: 3.2, sample: 8, withoutDates: 0 },
    })),
  };
  const service = new DeliveryService(repository as never, { get: async () => mode }, () => new Date('2026-12-05T10:00:00Z'), outcomes as never);
  return { service, repository, outcomes };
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

  it('does not read courier outcomes without a courier', async () => {
    const { service, outcomes } = setup('none');
    const { courier } = await service.overview('s1', { days: 30 });
    expect(outcomes.read).not.toHaveBeenCalled();
    expect(courier.outcomes).toBeNull();
  });

  it('with Bosta, fills the courier metrics from the shared outcome numbers and says what it cannot know', async () => {
    const { service, outcomes } = setup('bosta');
    const { courier, courierMode } = await service.overview('s1', { days: 30 });
    expect(courierMode).toBe('bosta');
    expect(outcomes.read).toHaveBeenCalledWith('s1', expect.objectContaining({ days: 30 }));
    expect(courier.deliveryRate).toEqual({ state: 'AVAILABLE', value: 0.8, sample: 10 });
    expect(courier.returnToOriginRate).toEqual({ state: 'AVAILABLE', value: 0.1, sample: 10 });
    expect(courier.averageDeliveryDays).toEqual({ state: 'AVAILABLE', value: 3.2, sample: 8 });
    expect(courier.refusalRate.state).toBe('DATA_NOT_SYNCED');
  });

  it('says courier data is pending, not zero, when no order has a final outcome yet', async () => {
    const { service, outcomes } = setup('bosta');
    outcomes.read.mockResolvedValueOnce({
      deliveryRate: { state: 'NO_FINAL_ORDERS', value: null, of: 0 },
      returnToOriginRate: { state: 'NO_FINAL_ORDERS', value: null, of: 0 },
      averageDeliveryDays: { state: 'NO_DELIVERED_ORDERS', value: null, sample: 0, withoutDates: 0 },
    } as never);
    const { courier } = await service.overview('s1', { days: 30 });
    expect(courier.deliveryRate.state).toBe('COURIER_DATA_PENDING');
    expect(courier.averageDeliveryDays.state).toBe('COURIER_DATA_PENDING');
    expect(JSON.stringify(courier.deliveryRate)).not.toMatch(/"value"/);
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
