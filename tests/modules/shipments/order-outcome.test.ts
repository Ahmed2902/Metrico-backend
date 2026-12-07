import { describe, expect, it } from 'vitest';

import { deriveOrderOutcome, type OutcomeShipment } from '../../../src/modules/shipments/order-outcome.js';

const fwd = (status: OutcomeShipment['status'], extra: Partial<OutcomeShipment> = {}): OutcomeShipment => ({ kind: 'FORWARD', status, ...extra });

describe('deriveOrderOutcome', () => {
  it('says nothing is linked when there are no shipments', () => {
    expect(deriveOrderOutcome([])).toEqual({ outcome: 'NO_SHIPMENT', customerReturn: 'NONE' });
  });

  it('one delivered shipment delivers the order', () => {
    expect(deriveOrderOutcome([fwd('DELIVERED')]).outcome).toBe('DELIVERED');
  });

  it('needs every shipment delivered (SHP-07): one of two is only partial', () => {
    expect(deriveOrderOutcome([fwd('DELIVERED'), fwd('IN_TRANSIT')]).outcome).toBe('PARTIALLY_DELIVERED');
    expect(deriveOrderOutcome([fwd('DELIVERED'), fwd('DELIVERED')]).outcome).toBe('DELIVERED');
    expect(deriveOrderOutcome([fwd('DELIVERED'), fwd('CANCELLED')]).outcome).toBe('PARTIALLY_DELIVERED');
  });

  it('is in progress while any shipment moves and none has been delivered', () => {
    expect(deriveOrderOutcome([fwd('CREATED')]).outcome).toBe('IN_PROGRESS');
    expect(deriveOrderOutcome([fwd('OUT_FOR_DELIVERY'), fwd('EXCEPTION')]).outcome).toBe('IN_PROGRESS');
  });

  it('is returned when the parcel came back to the merchant', () => {
    expect(deriveOrderOutcome([fwd('EXCEPTION'), { kind: 'RETURN_TO_SENDER', status: 'RETURNED' }]).outcome).toBe('RETURNED');
  });

  it('is failed on an exception with nothing moving, and cancelled only when all are', () => {
    expect(deriveOrderOutcome([fwd('EXCEPTION')]).outcome).toBe('FAILED');
    expect(deriveOrderOutcome([fwd('CANCELLED'), fwd('CANCELLED')]).outcome).toBe('CANCELLED');
  });

  it('never calls an order delivered because of a shipment it cannot read (SHP-10)', () => {
    expect(deriveOrderOutcome([fwd('UNKNOWN')]).outcome).toBe('UNKNOWN');
    expect(deriveOrderOutcome([{ kind: 'UNKNOWN', status: 'UNKNOWN' }]).outcome).toBe('UNKNOWN');
    expect(deriveOrderOutcome([fwd('DELIVERED'), fwd('UNKNOWN')]).outcome).toBe('PARTIALLY_DELIVERED');
  });

  it('ignores a shipment replaced by a successor (SHP-08)', () => {
    expect(deriveOrderOutcome([fwd('EXCEPTION', { successorShipmentId: 'new' }), fwd('DELIVERED')]).outcome).toBe('DELIVERED');
  });

  it('reports a customer return separately and leaves the delivery outcome alone', () => {
    expect(deriveOrderOutcome([fwd('DELIVERED'), { kind: 'CUSTOMER_RETURN', status: 'RETURNED' }])).toEqual({ outcome: 'DELIVERED', customerReturn: 'COMPLETED' });
    expect(deriveOrderOutcome([fwd('DELIVERED'), { kind: 'CUSTOMER_RETURN', status: 'IN_TRANSIT' }]).customerReturn).toBe('IN_PROGRESS');
  });
});
