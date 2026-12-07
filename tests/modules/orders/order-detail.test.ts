import { describe, expect, it } from 'vitest';

import { customerKind, orderFlags, section } from '../../../src/modules/orders/index.js';

const base = { isTest: false, isB2B: false, cancelledAt: null, financialStatus: 'PAID', fulfilmentStatus: 'UNFULFILLED', hasShipment: false, courierConnected: false, refundedQuantity: 0, regionStatus: null };

describe('order detail helpers (sidebar)', () => {
  it('a failing section says why instead of hiding the rest', async () => {
    expect(await section(async () => 5)).toEqual({ state: 'AVAILABLE', data: 5 });
    const failed = await section(async () => {
      throw Object.assign(new Error('Order not found'), { code: 'ORDER_NOT_FOUND' });
    });
    expect(failed).toEqual({ state: 'UNAVAILABLE', code: 'ORDER_NOT_FOUND', reason: 'Order not found' });
  });

  it('new, returning and unknown customers; unknown never reads as new', () => {
    expect(customerKind({ customerOrderIndex: 1, daysToConversion: null, customerJourneyReady: null })).toMatchObject({ kind: 'NEW', orderNumber: 1 });
    expect(customerKind({ customerOrderIndex: 3, daysToConversion: null, customerJourneyReady: null })).toMatchObject({ kind: 'RETURNING', orderNumber: 3 });
    const unknown = customerKind({ customerOrderIndex: null, daysToConversion: null, customerJourneyReady: null });
    expect(unknown).toMatchObject({ kind: 'UNKNOWN', orderNumber: null });
    expect(unknown.reason).toMatch(/not available/);
  });

  it('flags only real states', () => {
    expect(orderFlags(base)).toEqual([]);
    expect(orderFlags({ ...base, isTest: true, isB2B: true, refundedQuantity: 2 }).map((f) => f.code)).toEqual(['TEST_ORDER', 'B2B_ORDER', 'HAS_REFUNDS']);
    expect(orderFlags({ ...base, cancelledAt: new Date() }).map((f) => f.code)).toEqual(['CANCELLED']);
  });

  it('fulfilled with a courier but no shipment warns; without a courier or when shipped it does not', () => {
    const fulfilled = { ...base, fulfilmentStatus: 'FULFILLED' };
    expect(orderFlags({ ...fulfilled, courierConnected: true }).map((f) => f.code)).toEqual(['FULFILLED_NO_SHIPMENT']);
    expect(orderFlags({ ...fulfilled, courierConnected: false })).toEqual([]);
    expect(orderFlags({ ...fulfilled, courierConnected: true, hasShipment: true })).toEqual([]);
    expect(orderFlags({ ...fulfilled, courierConnected: true, cancelledAt: new Date() }).map((f) => f.code)).toEqual(['CANCELLED']);
  });

  it('an unmatched region is flagged', () => {
    expect(orderFlags({ ...base, regionStatus: 'UNMATCHED' }).map((f) => f.code)).toEqual(['REGION_UNMATCHED']);
  });
});
