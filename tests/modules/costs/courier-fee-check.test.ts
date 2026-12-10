import { describe, expect, it } from 'vitest';

import { checkCourierFees, feeTolerance, summariseFeeFlags, type FeeShipment } from '../../../src/modules/costs/courier-fee-check.js';
import { EMPTY_RATES, type RateCardRow } from '../../../src/modules/costs/courier-rate-card.js';

const card: RateCardRow = {
  id: 'c1',
  currencyCode: 'EGP',
  effectiveFrom: new Date('2026-11-01T00:00:00Z'),
  effectiveUntil: null,
  defaults: { deliveryFee: 60, returnFee: 30, codFlat: null, codPercent: 2 },
  regions: { 'EG-ALX': { ...EMPTY_RATES, deliveryFee: 80 } },
};
let n = 0;
const ship = (over: Partial<FeeShipment> = {}): FeeShipment => ({
  id: `s${++n}`,
  trackingNumber: `T${n}`,
  kind: 'FORWARD',
  status: 'DELIVERED',
  createdAt: new Date('2026-12-02T10:00:00Z'),
  shippingFee: 60,
  codFee: null,
  codAmount: null,
  currencyCode: 'EGP',
  orderId: `o${n}`,
  orderName: `#${n}`,
  regionKey: 'EG-C',
  regionName: 'Cairo',
  ...over,
});
const flagsOf = (shipments: FeeShipment[], cards = [card]) => checkCourierFees(shipments, cards);

describe('courier fee check (AHM-275)', () => {
  describe('delivery fee', () => {
    it('flags a delivery fee above the region rate with expected, charged and the difference', () => {
      const { flags } = flagsOf([ship({ shippingFee: 90 })]);
      expect(flags).toHaveLength(1);
      expect(flags[0]).toMatchObject({ type: 'DELIVERY_FEE_ABOVE_RATE', expected: 60, charged: 90, difference: 30, currencyCode: 'EGP', regionName: 'Cairo' });
      expect(flags[0]!.message).toContain('zone tier');
    });
    it('uses the region rate when the region has one', () => {
      expect(flagsOf([ship({ regionKey: 'EG-ALX', regionName: 'Alexandria', shippingFee: 80 })]).flags).toHaveLength(0);
      expect(flagsOf([ship({ regionKey: 'EG-ALX', regionName: 'Alexandria', shippingFee: 100 })]).flags[0]).toMatchObject({ expected: 80, difference: 20 });
    });
    it('does not flag a fee at or below the rate', () => {
      expect(flagsOf([ship({ shippingFee: 60 }), ship({ shippingFee: 40 })]).flags).toHaveLength(0);
    });
    it('does not flag rounding: within the tolerance is fine, just above it is flagged', () => {
      expect(feeTolerance(60)).toBe(1.2);
      expect(feeTolerance(10)).toBe(0.5);
      expect(flagsOf([ship({ shippingFee: 61.2 })]).flags).toHaveLength(0);
      expect(flagsOf([ship({ shippingFee: 61.21 })]).flags).toHaveLength(1);
      expect(flagsOf([ship({ shippingFee: 60.4 })]).flags).toHaveLength(0);
    });
    it('checks a parcel with an unknown region against the card default', () => {
      expect(flagsOf([ship({ regionKey: null, regionName: null, shippingFee: 75 })]).flags[0]).toMatchObject({ expected: 60, difference: 15 });
    });
  });

  describe('COD fee', () => {
    it('flags a COD fee above a percentage of the cash collected', () => {
      const { flags } = flagsOf([ship({ shippingFee: 60, codAmount: 1000, codFee: 35 })]);
      expect(flags).toHaveLength(1);
      expect(flags[0]).toMatchObject({ type: 'COD_FEE_ABOVE_RATE', expected: 20, charged: 35, difference: 15 });
    });
    it('flags a COD fee above a flat rate', () => {
      const flat = { ...card, defaults: { ...card.defaults, codPercent: null, codFlat: 10 } };
      expect(flagsOf([ship({ codFee: 25, codAmount: 500 })], [flat]).flags[0]).toMatchObject({ type: 'COD_FEE_ABOVE_RATE', expected: 10, difference: 15 });
    });
    it('does not flag a COD fee within the tolerance of the percentage', () => {
      expect(flagsOf([ship({ codAmount: 1000, codFee: 20.5 })]).flags).toHaveLength(0);
    });
    it('does not compare a percentage rate when the cash amount is unknown, and says nothing was checked for it', () => {
      const out = flagsOf([ship({ shippingFee: null, codAmount: null, codFee: 500 })]);
      expect(out.flags).toHaveLength(0);
      expect(out.coverage.checked).toBe(0);
    });
    it('gives both flags for one parcel that is over on both fees', () => {
      const out = flagsOf([ship({ shippingFee: 100, codAmount: 1000, codFee: 50 })]);
      expect(out.flags.map((f) => f.type).sort()).toEqual(['COD_FEE_ABOVE_RATE', 'DELIVERY_FEE_ABOVE_RATE']);
      expect(out.coverage.checked).toBe(1);
    });
  });

  describe('return charges', () => {
    it('flags a return fee above the return rate', () => {
      const { flags } = flagsOf([ship({ kind: 'RETURN_TO_SENDER', status: 'RETURNED', shippingFee: 55 })]);
      expect(flags[0]).toMatchObject({ type: 'RETURN_FEE_ABOVE_RATE', expected: 30, charged: 55, difference: 25 });
    });
    it('flags every return leg after the first on the same order, for its whole fee', () => {
      const first = ship({ kind: 'RETURN_TO_SENDER', status: 'RETURNED', shippingFee: 30, orderId: 'ord', createdAt: new Date('2026-12-02T10:00:00Z') });
      const second = ship({ kind: 'RETURN_TO_SENDER', status: 'RETURN_IN_PROGRESS', shippingFee: 30, orderId: 'ord', createdAt: new Date('2026-12-04T10:00:00Z') });
      const { flags } = flagsOf([second, first]);
      expect(flags).toHaveLength(1);
      expect(flags[0]).toMatchObject({ type: 'DUPLICATE_RETURN_CHARGE', shipmentId: second.id, expected: 0, charged: 30, difference: 30 });
    });
    it('does not call two returns on different orders, or a cancelled leg, a duplicate', () => {
      const a = ship({ kind: 'RETURN_TO_SENDER', status: 'RETURNED', shippingFee: 30, orderId: 'a' });
      const b = ship({ kind: 'RETURN_TO_SENDER', status: 'RETURNED', shippingFee: 30, orderId: 'b' });
      const cancelled = ship({ kind: 'RETURN_TO_SENDER', status: 'CANCELLED', shippingFee: 30, orderId: 'a' });
      expect(flagsOf([a, b, cancelled]).flags).toHaveLength(0);
    });
    it('does not treat a return leg with no fee as a charge', () => {
      const a = ship({ kind: 'RETURN_TO_SENDER', status: 'RETURNED', shippingFee: 30, orderId: 'a' });
      const b = ship({ kind: 'CUSTOMER_RETURN', status: 'RETURN_IN_PROGRESS', shippingFee: null, orderId: 'a' });
      expect(flagsOf([a, b]).flags).toHaveLength(0);
    });
  });

  describe('what is never compared', () => {
    it('with no rate card there are no flags, duplicates included', () => {
      const a = ship({ kind: 'RETURN_TO_SENDER', status: 'RETURNED', shippingFee: 30, orderId: 'a' });
      const b = ship({ kind: 'RETURN_TO_SENDER', status: 'RETURNED', shippingFee: 30, orderId: 'a', createdAt: new Date('2026-12-03T00:00:00Z') });
      expect(flagsOf([ship({ shippingFee: 500 }), a, b], []).flags).toHaveLength(0);
    });
    it('a card that has no fees compares nothing', () => {
      const empty = { ...card, defaults: EMPTY_RATES, regions: {} };
      expect(flagsOf([ship({ shippingFee: 500 })], [empty]).flags).toHaveLength(0);
    });
    it('a parcel created before the card started is not compared', () => {
      const out = flagsOf([ship({ shippingFee: 500, createdAt: new Date('2026-10-01T00:00:00Z') })]);
      expect(out.flags).toHaveLength(0);
      expect(out.coverage.notChecked.noRateCard).toBe(1);
    });
    it('uses the card that applied when the parcel was created', () => {
      const oldCard = { ...card, id: 'old', effectiveFrom: new Date('2026-10-01T00:00:00Z'), effectiveUntil: new Date('2026-11-01T00:00:00Z'), defaults: { ...card.defaults, deliveryFee: 100 } };
      const out = flagsOf([ship({ shippingFee: 90, createdAt: new Date('2026-10-15T00:00:00Z') }), ship({ shippingFee: 90 })], [oldCard, card]);
      expect(out.flags).toHaveLength(1);
      expect(out.flags[0]!.expected).toBe(60);
    });
    it('a fee the courier did not report is skipped, not treated as 0 or as an overcharge', () => {
      const out = flagsOf([ship({ shippingFee: null, codFee: null })]);
      expect(out.flags).toHaveLength(0);
      expect(out.coverage.checked).toBe(0);
    });
    it('a currency that is unknown or different from the card is not compared', () => {
      const out = flagsOf([ship({ shippingFee: 500, currencyCode: 'USD' }), ship({ shippingFee: 500, currencyCode: null })]);
      expect(out.flags).toHaveLength(0);
      expect(out.coverage.notChecked).toMatchObject({ currencyMismatch: 1, currencyUnknown: 1 });
    });
    it('a parcel still on its way, or of an unknown kind, is not compared', () => {
      expect(flagsOf([ship({ shippingFee: 500, status: 'IN_TRANSIT' }), ship({ shippingFee: 500, kind: 'CASH_COLLECTION' }), ship({ shippingFee: 500, kind: 'UNKNOWN' })]).flags).toHaveLength(0);
    });
  });

  it('adds the flags up per currency and per type', () => {
    const { flags } = flagsOf([ship({ shippingFee: 90 }), ship({ shippingFee: 70.1, codAmount: 1000, codFee: 30 })]);
    const totals = summariseFeeFlags(flags);
    expect(totals.flags).toBe(3);
    expect(totals.byType).toMatchObject({ DELIVERY_FEE_ABOVE_RATE: 2, COD_FEE_ABOVE_RATE: 1 });
    expect(totals.byCurrency).toEqual([{ currencyCode: 'EGP', flags: 3, overcharged: 30 + 10.1 + 10 }]);
  });
});
