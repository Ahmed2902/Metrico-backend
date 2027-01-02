import { describe, expect, it } from 'vitest';

import { trackingKey } from '../../../src/lib/tracking-key.js';
import { decideMatch, normalizeReference, orderLookupForms, shipmentReferenceForms, shopHandleOf } from '../../../src/modules/shipments/shipment-matching.js';

describe('normalizeReference', () => {
  it('trims and drops one leading #, nothing else', () => {
    expect(normalizeReference(' #1042 ')).toBe('1042');
    expect(normalizeReference('##1042')).toBe('#1042');
    expect(normalizeReference('EG-1042')).toBe('EG-1042');
    expect(normalizeReference('')).toBeNull();
    expect(normalizeReference('   ')).toBeNull();
    expect(normalizeReference(null)).toBeNull();
    expect(normalizeReference('x'.repeat(301))).toBeNull();
  });
});

describe('the reference written by the Bosta Shopify app', () => {
  const handle = shopHandleOf('My-Shop.myshopify.com');
  it('reads the order name after this shop\'s own handle', () => {
    expect(handle).toBe('my-shop');
    expect(normalizeReference('my-shop:#1042', handle)).toBe('1042');
    expect(normalizeReference(' my-shop: #1042 ', handle)).toBe('1042');
    expect(normalizeReference('my-shop.myshopify.com:#1042', handle)).toBe('1042');
    expect(normalizeReference('my-shop:#EG-1042#', handle)).toBe('EG-1042#');
    expect(normalizeReference('my-shop:', handle)).toBeNull();
  });
  it('keeps the whole text for another shop, so it can never match an order here', () => {
    expect(normalizeReference('other-shop:#1042', handle)).toBe('other-shop:#1042');
    expect(normalizeReference('not-my-shop:#1042', handle)).toBe('not-my-shop:#1042');
    expect(normalizeReference('my-shop:#1042')).toBe('my-shop:#1042');
  });
  it('finds parcels that share the order in any of the forms', () => {
    expect(shipmentReferenceForms('1042', 'my-shop')).toEqual(['1042', '#1042', 'my-shop:1042', 'my-shop:#1042', 'my-shop.myshopify.com:1042', 'my-shop.myshopify.com:#1042']);
    expect(shipmentReferenceForms('1042', null)).toEqual(['1042', '#1042']);
  });
});

describe('orderLookupForms', () => {
  it('looks up the name with and without #, and a numeric reference as a Shopify order id', () => {
    expect(orderLookupForms('1042')).toEqual({ names: ['1042', '#1042'], shopifyOrderId: 'gid://shopify/Order/1042' });
    expect(orderLookupForms('EG-1042').shopifyOrderId).toBeNull();
  });
});

describe('decideMatch', () => {
  const placedAt = new Date('2026-12-01T10:00:00Z');
  const one = [{ id: 'o1', field: 'name' as const, placedAt }];
  it('links on one exact order and no other shipment with the reference (SHP-02)', () => {
    expect(decideMatch({ reference: '1042', orders: one, otherShipmentsWithReference: 0 })).toEqual({ outcome: 'LINK', orderId: 'o1', field: 'name' });
  });
  it('never links without a reference, and never on anything but the reference (SHP-03)', () => {
    expect(decideMatch({ reference: null, orders: one, otherShipmentsWithReference: 0 })).toEqual({ outcome: 'NO_REFERENCE' });
  });
  it('stays unmatched when no order has the reference yet', () => {
    expect(decideMatch({ reference: '9', orders: [], otherShipmentsWithReference: 0 })).toEqual({ outcome: 'NO_ORDER' });
  });
  it('stays unmatched when two orders carry it (SHP-04)', () => {
    expect(decideMatch({ reference: '9', orders: [{ id: 'a', field: 'name', placedAt }, { id: 'b', field: 'shopifyOrderId', placedAt }], otherShipmentsWithReference: 0 })).toEqual({ outcome: 'AMBIGUOUS_ORDER' });
  });
  it('counts the same order found twice as one order', () => {
    expect(decideMatch({ reference: '9', orders: [{ id: 'a', field: 'name', placedAt }, { id: 'a', field: 'name', placedAt }], otherShipmentsWithReference: 0 }).outcome).toBe('LINK');
  });
  it('stays unmatched when another live shipment carries the same reference (SHP-04)', () => {
    expect(decideMatch({ reference: '9', orders: one, otherShipmentsWithReference: 1 })).toEqual({ outcome: 'AMBIGUOUS_SHIPMENT' });
  });

  const base = { reference: null, orders: [], otherShipmentsWithReference: 0 };
  const order = (id: string, at = placedAt) => ({ id, placedAt: at });
  const tracked = (...ids: string[]) => ({ orders: ids.map((id) => order(id)), otherShipments: 0 });

  it('links on the tracking number of one order, without any reference', () => {
    expect(decideMatch({ ...base, tracking: tracked('o1') })).toEqual({ outcome: 'LINK', orderId: 'o1', field: 'trackingNumber' });
    expect(decideMatch({ ...base, reference: 'note', tracking: tracked('o1') }).outcome).toBe('LINK');
  });
  it('links nothing when the order number and the tracking number name different orders', () => {
    expect(decideMatch({ ...base, reference: '9', orders: one, tracking: tracked('o2') })).toEqual({ outcome: 'CONFLICT' });
    expect(decideMatch({ ...base, reference: '9', orders: one, tracking: tracked('o2', 'o3') })).toEqual({ outcome: 'CONFLICT' });
  });
  it('lets the tracking number settle a reference two parcels or two orders share', () => {
    expect(decideMatch({ reference: '9', orders: one, otherShipmentsWithReference: 1, tracking: tracked('o1') })).toMatchObject({ outcome: 'LINK', orderId: 'o1' });
    expect(decideMatch({ ...base, reference: '9', orders: [...one, { id: 'o2', field: 'name', placedAt }], tracking: tracked('o2') })).toMatchObject({ outcome: 'LINK', orderId: 'o2' });
  });
  it('does not choose between orders or parcels that share a tracking number, unless the order number names one', () => {
    expect(decideMatch({ ...base, tracking: tracked('o1', 'o2') })).toEqual({ outcome: 'AMBIGUOUS_ORDER' });
    expect(decideMatch({ ...base, tracking: { orders: [order('o1')], otherShipments: 1 } })).toEqual({ outcome: 'AMBIGUOUS_SHIPMENT' });
    expect(decideMatch({ ...base, reference: '9', orders: one, tracking: tracked('o1', 'o2') })).toMatchObject({ outcome: 'LINK', orderId: 'o1' });
  });
  it('never links a parcel to an order placed after it was made', () => {
    const parcelAt = new Date('2023-12-12T00:00:00Z');
    expect(decideMatch({ ...base, reference: '9', orders: one, parcelAt })).toEqual({ outcome: 'PARCEL_OLDER_THAN_ORDER' });
    expect(decideMatch({ ...base, tracking: tracked('o1'), parcelAt })).toEqual({ outcome: 'PARCEL_OLDER_THAN_ORDER' });
    // The older order of the same name is the one.
    expect(decideMatch({ ...base, reference: '9', orders: [...one, { id: 'old', field: 'name', placedAt: new Date('2023-12-11T00:00:00Z') }], parcelAt })).toMatchObject({ outcome: 'LINK', orderId: 'old' });
    // A day of difference between two clocks is not "before", and an unknown time proves nothing.
    expect(decideMatch({ ...base, reference: '9', orders: one, parcelAt: new Date('2026-11-30T10:00:00Z') }).outcome).toBe('LINK');
    expect(decideMatch({ ...base, reference: '9', orders: one, parcelAt: null }).outcome).toBe('LINK');
  });
  it('does not link an order a person refused', () => {
    expect(decideMatch({ ...base, reference: '9', orders: one, refusedOrderIds: new Set(['o1']) })).toEqual({ outcome: 'REJECTED' });
    expect(decideMatch({ ...base, tracking: tracked('o1'), refusedOrderIds: new Set(['o2']) }).outcome).toBe('LINK');
  });
});

describe('trackingKey', () => {
  it('ignores spaces, a leading #, case and Arabic digits, and nothing else', () => {
    expect(trackingKey(' 7123 4567 ')).toBe('71234567');
    expect(trackingKey('#ab12345')).toBe('AB12345');
    expect(trackingKey('٧١٢٣٤٥٦٧')).toBe('71234567');
    expect(trackingKey('71234567')).not.toBe(trackingKey('71234568'));
    for (const bad of [null, '', '1234', 'pending', 'https://bosta.co/1234567', 'x'.repeat(65) + '1']) expect(trackingKey(bad)).toBeNull();
  });
});
