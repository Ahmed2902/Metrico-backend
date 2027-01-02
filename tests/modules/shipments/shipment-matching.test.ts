import { describe, expect, it } from 'vitest';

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
  const one = [{ id: 'o1', field: 'name' as const }];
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
    expect(decideMatch({ reference: '9', orders: [{ id: 'a', field: 'name' }, { id: 'b', field: 'shopifyOrderId' }], otherShipmentsWithReference: 0 })).toEqual({ outcome: 'AMBIGUOUS_ORDER' });
  });
  it('counts the same order found twice as one order', () => {
    expect(decideMatch({ reference: '9', orders: [{ id: 'a', field: 'name' }, { id: 'a', field: 'name' }], otherShipmentsWithReference: 0 }).outcome).toBe('LINK');
  });
  it('stays unmatched when another live shipment carries the same reference (SHP-04)', () => {
    expect(decideMatch({ reference: '9', orders: one, otherShipmentsWithReference: 1 })).toEqual({ outcome: 'AMBIGUOUS_SHIPMENT' });
  });
});
