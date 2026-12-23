import { describe, expect, it } from 'vitest';
import { normaliseReturnReason, returnsBreakdown, RETURN_REASONS, type ReturnShipment } from '../../../src/modules/shipments/return-reasons.js';

const ship = (over: Partial<ReturnShipment> = {}): ReturnShipment => ({ date: '2026-03-10', status: 'RETURNED', city: 'Cairo', reasonText: null, sendFee: 40, returnFee: 20, ...over });

describe('normaliseReturnReason (AHM-311)', () => {
  it.each([
    ['Customer not answering the phone', 'NOT_ANSWERING'],
    ['Consignee unreachable', 'NOT_ANSWERING'],
    ['Customer rejected the order at the door', 'REJECTED_AT_DOOR'],
    ['Refused to receive', 'REJECTED_AT_DOOR'],
    ['Wrong address', 'WRONG_ADDRESS'],
    ['Incomplete address details', 'WRONG_ADDRESS'],
    ['Customer changed his mind', 'CHANGED_MIND'],
    ['Damaged item', 'STORE_ISSUE'],
    ['Wrong item sent', 'STORE_ISSUE'],
    ['Courier delayed', 'COURIER_ISSUE'],
    ['Something unusual happened', 'OTHER'],
    ['', 'UNKNOWN'],
    [null, 'UNKNOWN'],
  ])('%s -> %s', (text, expected) => {
    expect(normaliseReturnReason(text as string | null)).toBe(expected);
  });
});

describe('returnsBreakdown', () => {
  const returns = [
    ship({ reasonText: 'not answering' }), ship({ reasonText: 'not answering' }), ship({ reasonText: 'rejected' }),
    ship({ reasonText: 'damaged' }), ship({ reasonText: 'courier delay' }), ship({ reasonText: null }),
  ];

  it('shares add up to 100 and every reason appears, including unknown', () => {
    const b = returnsBreakdown(returns, []);
    expect(b.why.map((r) => r.reason)).toEqual([...RETURN_REASONS]);
    expect(b.why.reduce((s, r) => s + (r.sharePercent ?? 0), 0)).toBeCloseTo(100, 0);
    expect(b.who.reduce((s, r) => s + r.count, 0)).toBe(returns.length);
    expect(b.why.find((r) => r.reason === 'UNKNOWN')!.count).toBe(1);
  });

  it('gives the cost per return from both fees and is Unknown, not partial, when a fee is missing', () => {
    expect(returnsBreakdown([ship(), ship()], []).cost).toMatchObject({ total: 120, perReturn: 60, returnsWithBothFees: 2 });
    const partial = returnsBreakdown([ship(), ship({ returnFee: null })], []).cost;
    expect(partial.total).toBeNull();
    expect(partial.knownTotal).toBe(60);
    expect(partial.returnsWithBothFees).toBe(1);
  });

  it('hides areas with too few parcels and compares the rest with the store average', () => {
    const cairo = Array.from({ length: 12 }, (_, i) => ship({ city: 'Cairo', status: i < 6 ? 'RETURNED' : 'DELIVERED' }));
    const giza = Array.from({ length: 20 }, (_, i) => ship({ city: 'Giza', status: i < 2 ? 'RETURNED' : 'DELIVERED' }));
    const tiny = [ship({ city: 'Luxor' })];
    const b = returnsBreakdown([...cairo, ...giza, ...tiny], []);
    expect(b.areas.rows.map((r) => r.area)).toEqual(['Cairo', 'Giza']);
    expect(b.areas.hiddenForTooFewParcels).toBe(1);
    expect(b.areas.rows[0]).toMatchObject({ returnRate: 50, previousReturnRate: null });
    expect(b.areas.rows[0]!.vsStore).toBeGreaterThan(0);
  });

  it('has no previous rate when the previous period had no parcels, and no driver ranking', () => {
    const b = returnsBreakdown(returns, []);
    expect(b.previousReturnRate).toBeNull();
    expect(b.drivers.state).toBe('NOT_AVAILABLE');
    expect(JSON.stringify(b)).not.toMatch(/not answering|rejected|damaged/);
  });

  it('ranks districts with their city, so two districts of the same name stay apart', () => {
    const list = (city: string, returned: number) => Array.from({ length: 10 }, (_, i) => ship({ city, district: 'Downtown', status: i < returned ? 'RETURNED' : 'DELIVERED' }));
    const b = returnsBreakdown([...list('Assiut', 6), ...list('Mansoura', 1), ship({ city: null, district: 'Dokki' })], []);
    expect(b.districts.rows.map((r) => [r.area, r.returnRate])).toEqual([['Assiut, Downtown', 60], ['Mansoura, Downtown', 10]]);
    expect(b.drivers.state).toBe('NOT_AVAILABLE');
  });
});
