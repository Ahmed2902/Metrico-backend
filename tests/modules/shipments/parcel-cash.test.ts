import { describe, expect, it } from 'vitest';

import { parcelCash } from '../../../src/modules/shipments/parcel-cash.js';

const parcel = { kind: 'FORWARD', codAmount: null, payment: null };
const paid = (...gatewayKeys: string[]) => ({ status: 'PAID', gatewayKeys });

describe('the cash a parcel stands for', () => {
  it('is the amount the courier gave', () => {
    expect(parcelCash({ ...parcel, codAmount: 500, payment: paid('paymob') })).toBe(500);
    expect(parcelCash({ ...parcel, codAmount: 0, payment: paid('cash_on_delivery_cod') })).toBe(0);
  });
  it('is a known 0 for an order paid another way', () => {
    expect(parcelCash({ ...parcel, payment: paid('paymob') })).toBe(0);
    expect(parcelCash({ ...parcel, payment: { status: 'PENDING', gatewayKeys: ['bank_transfer'] } })).toBe(0);
  });
  it('is Unknown, never 0, for cash on delivery without an amount, unknown payment methods and no linked order', () => {
    expect(parcelCash({ ...parcel, payment: paid('cash_on_delivery_cod') })).toBeNull();
    expect(parcelCash({ ...parcel, payment: paid('paymob', 'cash_on_delivery_cod') })).toBeNull();
    expect(parcelCash({ ...parcel, payment: paid() })).toBeNull();
    expect(parcelCash(parcel)).toBeNull();
    // Its own name for cash: the order is not paid yet, so nothing is said to be 0.
    expect(parcelCash({ ...parcel, payment: { status: 'PENDING', gatewayKeys: ['pay_at_the_door'] } })).toBeNull();
  });
  it('is 0 for a return the customer asked for: that cash was collected', () => {
    expect(parcelCash({ ...parcel, kind: 'CUSTOMER_RETURN', codAmount: 500 })).toBe(0);
  });
  it('is on the first parcel when the way back is a parcel of its own', () => {
    const back = { kind: 'RETURN_TO_SENDER', codAmount: null, payment: paid('cash_on_delivery_cod') };
    expect(parcelCash({ ...back, codAmount: 0, outboundCod: [500] })).toBe(500);
    expect(parcelCash({ ...back, outboundCod: [500, null] })).toBe(500);
    expect(parcelCash({ ...back, outboundCod: [null] })).toBeNull();
    expect(parcelCash(back)).toBeNull();
  });
});
