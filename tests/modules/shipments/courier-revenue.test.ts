import { describe, expect, it } from 'vitest';

import { deriveCourierRevenueEvidence, type RevenueShipment } from '../../../src/modules/shipments/courier-revenue.js';
import { FXT_SHP_001, FXT_SHP_002 } from '../../fixtures/shipment.js';

const d = (day: number) => new Date(`2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`);
const ship = (over: Partial<RevenueShipment> = {}): RevenueShipment => ({
  kind: 'FORWARD',
  status: 'IN_TRANSIT',
  statusOccurredAt: d(2),
  everDelivered: false,
  ...over,
});

describe('deriveCourierRevenueEvidence', () => {
  it('confirms delivery on the courier delivery date', () => {
    const e = deriveCourierRevenueEvidence([ship({ status: 'DELIVERED', statusOccurredAt: d(3), everDelivered: true })]);
    expect(e).toMatchObject({ verifiedOutcome: 'DELIVERED', reason: 'DELIVERED', eventAt: d(3) });
  });

  it('uses the last delivery date when the order shipped in two parcels', () => {
    const e = deriveCourierRevenueEvidence([
      ship({ status: 'DELIVERED', statusOccurredAt: d(3), everDelivered: true }),
      ship({ status: 'DELIVERED', statusOccurredAt: d(5), everDelivered: true }),
    ]);
    expect(e).toMatchObject({ verifiedOutcome: 'DELIVERED', eventAt: d(5) });
  });

  it('does not confirm or reverse an order that is only partly delivered', () => {
    const e = deriveCourierRevenueEvidence([
      ship({ status: 'DELIVERED', everDelivered: true }),
      ship({ status: 'RETURNED' }),
    ]);
    expect(e).toMatchObject({ verifiedOutcome: null, reason: 'PARTIALLY_DELIVERED' });
  });

  it('reverses a delivered shipment that later came back, on the return date, keeping the delivery date', () => {
    const e = deriveCourierRevenueEvidence([
      ship({ status: 'RETURNED', statusOccurredAt: d(6), everDelivered: true, deliveredAt: d(3) }),
    ]);
    expect(e).toMatchObject({ verifiedOutcome: 'RETURNED', reason: 'RETURNED_AFTER_DELIVERY', eventAt: d(6), recognisedAt: d(3) });
  });

  it('treats a parcel that came back without ever being delivered as failed', () => {
    const e = deriveCourierRevenueEvidence([ship({ status: 'RETURNED', statusOccurredAt: d(4) })]);
    expect(e).toMatchObject({ verifiedOutcome: 'FAILED', reason: 'RETURNED_BEFORE_DELIVERY', eventAt: d(4) });
  });

  it('reverses on the customer return pickup date and remembers when it was recognised', () => {
    const e = deriveCourierRevenueEvidence([
      ship({ status: 'DELIVERED', statusOccurredAt: d(3), everDelivered: true }),
      ship({ kind: 'CUSTOMER_RETURN', status: 'RETURNED', statusOccurredAt: d(7) }),
    ]);
    expect(e).toMatchObject({ verifiedOutcome: 'RETURNED', reason: 'CUSTOMER_RETURN_COMPLETED', eventAt: d(7), recognisedAt: d(3) });
  });

  it('keeps a delivered order delivered while the customer return is still on its way', () => {
    const e = deriveCourierRevenueEvidence([
      ship({ status: 'DELIVERED', statusOccurredAt: d(3), everDelivered: true }),
      ship({ kind: 'CUSTOMER_RETURN', status: 'IN_TRANSIT' }),
    ]);
    expect(e).toMatchObject({ verifiedOutcome: 'DELIVERED', customerReturnInProgress: true });
  });

  it('cancels when every shipment is cancelled', () => {
    expect(deriveCourierRevenueEvidence([ship({ status: 'CANCELLED', statusOccurredAt: d(2) })])).toMatchObject({
      verifiedOutcome: 'CANCELLED',
      eventAt: d(2),
    });
  });

  it('leaves an exception open: it can still be rescheduled', () => {
    expect(deriveCourierRevenueEvidence([ship({ status: 'EXCEPTION' })])).toMatchObject({
      verifiedOutcome: null,
      reason: 'EXCEPTION_NOT_FINAL',
    });
  });

  it('ignores a shipment replaced by a successor', () => {
    const e = deriveCourierRevenueEvidence([
      ship({ status: 'CANCELLED', successorShipmentId: 'next' }),
      ship({ status: 'DELIVERED', statusOccurredAt: d(5), everDelivered: true }),
    ]);
    expect(e).toMatchObject({ verifiedOutcome: 'DELIVERED', eventAt: d(5) });
  });

  it('says nothing without shipments, with an unreadable status, or while moving', () => {
    expect(deriveCourierRevenueEvidence([])).toMatchObject({ verifiedOutcome: null, reason: 'NO_SHIPMENT' });
    expect(deriveCourierRevenueEvidence([ship({ status: 'UNKNOWN' })])).toMatchObject({ reason: 'UNREADABLE' });
    expect(deriveCourierRevenueEvidence([ship()])).toMatchObject({ reason: 'IN_PROGRESS' });
  });

  it('keeps the date unknown when the courier gave none', () => {
    const e = deriveCourierRevenueEvidence([ship({ status: 'DELIVERED', statusOccurredAt: null, everDelivered: true })]);
    expect(e).toMatchObject({ verifiedOutcome: 'DELIVERED', eventAt: null });
  });

  // FXT-SHP-001/002: the same outcomes the order-facts fixtures expect, reached from shipments.
  it.each([
    ['latest-status-wins-and-reversal-is-flagged', [ship({ status: 'RETURNED', statusOccurredAt: d(6), everDelivered: true })]],
    ['return-to-sender-before-delivery-is-failed', [ship({ status: 'RETURNED' })]],
    [
      'customer-return-reverses-on-return-event-date',
      [ship({ status: 'DELIVERED', everDelivered: true }), ship({ kind: 'CUSTOMER_RETURN', status: 'RETURNED', statusOccurredAt: d(7) })],
    ],
    ['one-order-two-shipments-needs-all-delivered', [ship({ status: 'DELIVERED', everDelivered: true }), ship()]],
    ['unknown-provider-status-is-not-delivery', [ship({ status: 'UNKNOWN' })]],
  ] as const)('matches fixture %s', (caseKey, shipments) => {
    const entry = [...FXT_SHP_001, ...FXT_SHP_002].find((e) => e.caseKey === caseKey && e.courierMode === 'BOSTA');
    const expected = (entry?.facts as { engineInput?: { courier?: { verifiedOutcome?: string } } } | undefined)?.engineInput?.courier;
    expect(entry, caseKey).toBeDefined();
    expect(deriveCourierRevenueEvidence([...shipments]).verifiedOutcome).toBe(expected?.verifiedOutcome ?? null);
  });
});
