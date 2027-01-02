import { describe, expect, it } from 'vitest';

import { fit, mentionsInReference, suggestOrders, type SuggestionOrder, type SuggestionParcel } from '../../../src/modules/shipments/shipment-suggestion.js';

const at = new Date('2026-12-03T12:00:00Z');
const parcel = (over: Partial<SuggestionParcel> = {}): SuggestionParcel => ({
  id: 'p1', kind: 'FORWARD', at, codAmount: 570, currencyCode: 'EGP', city: 'Cairo', zone: 'Nasr City', items: 1, mentions: [], refusedOrderIds: new Set(), ...over,
});
const order = (over: Partial<SuggestionOrder> = {}): SuggestionOrder => ({
  id: 'o1', name: '#1042', placedAt: new Date('2026-12-02T09:00:00Z'), total: 570, currencyCode: 'EGP', partlySettled: false, regionKey: 'EG-C', city: 'Nasr City', items: 1, hasParcel: false, ...over,
});
const suggest = (parcels: SuggestionParcel[], orders: SuggestionOrder[], waiting = parcels, complete = true) => suggestOrders(parcels, orders, waiting, complete);

describe('a suggested order', () => {
  it('is likely when the cash and the governorate agree and nothing else fits, and says why', () => {
    expect(suggest([parcel()], [order()]).get('p1')).toEqual([
      { orderId: 'o1', orderName: '#1042', orderedAt: new Date('2026-12-02T09:00:00Z'), strength: 'LIKELY', reasons: ['SAME_CASH', 'SAME_REGION', 'SAME_AREA', 'CLOSE_DATE'] },
    ]);
  });

  it('is only possible when a part is unknown or something else fits as well', () => {
    const strengths = (...args: Parameters<typeof suggest>) => suggest(...args).get('p1')!.map((s) => s.strength);
    expect(strengths([parcel()], [order({ regionKey: null, city: null })])).toEqual(['POSSIBLE']);
    expect(strengths([parcel({ city: null, zone: null })], [order()])).toEqual(['POSSIBLE']);
    expect(strengths([parcel()], [order(), order({ id: 'o2', name: '#1043' })])).toEqual(['POSSIBLE', 'POSSIBLE']);
    // Another waiting parcel could be the order's just as well.
    expect(strengths([parcel()], [order()], [parcel({ id: 'p2' })])).toEqual(['POSSIBLE']);
    // Not everything was read, so "only one" is not known.
    expect(strengths([parcel()], [order()], [], false)).toEqual(['POSSIBLE']);
  });

  it('is not made when something known contradicts it', () => {
    expect(fit(parcel(), order({ total: 575 }))).toBeNull();
    expect(fit(parcel(), order({ regionKey: 'EG-ALX' }))).toBeNull();
    expect(fit(parcel({ mentions: ['1042'] }), order({ total: 900 }))).toBeNull();
    expect(fit(parcel(), order({ placedAt: new Date('2026-12-08T00:00:00Z') }))).toBeNull();
    expect(fit(parcel(), order({ placedAt: new Date('2026-11-01T00:00:00Z') }))).toBeNull();
    expect(fit(parcel(), order({ hasParcel: true }))).toBeNull();
    expect(fit(parcel({ kind: 'CUSTOMER_RETURN' }), order())).toBeNull();
    expect(fit(parcel({ refusedOrderIds: new Set(['o1']) }), order())).toBeNull();
  });

  it('is never made on a city and a day alone: dozens of orders share them', () => {
    expect(fit(parcel({ codAmount: 0 }), order())).toBeNull();
    expect(fit(parcel({ codAmount: null }), order())).toBeNull();
    // Cash in a currency nobody stated is not compared.
    expect(fit(parcel({ currencyCode: null }), order())).toBeNull();
  });

  it('takes a rounded cash amount, and a different one only when part of the order was paid or given back', () => {
    expect(fit(parcel(), order({ total: 569.75 }))).toContain('SAME_CASH');
    expect(fit(parcel(), order({ total: 571 }))).toBeNull();
    const reasons = fit(parcel({ mentions: ['1042'] }), order({ total: 900, partlySettled: true }));
    expect(reasons).toContain('ORDER_NUMBER_IN_NOTE');
    expect(reasons).not.toContain('SAME_CASH');
  });

  it('puts an order number written on the parcel above orders that only cost the same', () => {
    const found = suggest([parcel({ mentions: ['1043'] })], [order(), order({ id: 'o2', name: '#1043' })]).get('p1')!;
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ orderId: 'o2', strength: 'LIKELY' });
    // A prepaid parcel has no cash to compare; the number is enough.
    expect(suggest([parcel({ codAmount: 0, mentions: ['1042'] })], [order()]).get('p1')![0]).toMatchObject({ strength: 'LIKELY' });
  });

  it('offers a second parcel of an order only when the number is written on it, and never as likely', () => {
    expect(suggest([parcel({ mentions: ['1042'] })], [order({ hasParcel: true })]).get('p1')![0]!.strength).toBe('POSSIBLE');
  });

  it('counts the same number of items only above one, and shows at most three, best first', () => {
    expect(fit(parcel({ items: 3 }), order({ items: 3 }))).toContain('SAME_ITEMS');
    expect(fit(parcel({ items: 1 }), order({ items: 1 }))).not.toContain('SAME_ITEMS');
    const found = suggest([parcel({ items: 3 })], ['a', 'b', 'c', 'd'].map((id) => order({ id, items: id === 'd' ? 3 : 1 }))).get('p1')!;
    expect(found).toHaveLength(3);
    expect(found[0]!.orderId).toBe('d');
  });
});

describe('an order number inside a reference', () => {
  it('reads digits of an order number length, never a phone and never another shop', () => {
    expect(mentionsInReference('Order 1042')).toEqual(['1042']);
    expect(mentionsInReference('1042-A')).toEqual(['1042']);
    expect(mentionsInReference('Order EG-1042')).toEqual(['EG-1042']);
    expect(mentionsInReference('order1042 (2)')).toEqual(['1042']);
    expect(mentionsInReference('01001234567')).toEqual([]);
    expect(mentionsInReference('other-shop:#1042')).toEqual([]);
    expect(mentionsInReference(null)).toEqual([]);
  });
});
