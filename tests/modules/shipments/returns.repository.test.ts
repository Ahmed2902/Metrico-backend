import { describe, expect, it } from 'vitest';

import { closedParcels, type Leg } from '../../../src/modules/shipments/returns.repository.js';

const at = (day: number) => new Date(`2026-12-${String(day).padStart(2, '0')}T10:00:00Z`);
let n = 0;
const leg = (over: Partial<Leg>): Leg => ({ id: `l${(n += 1)}`, kind: 'FORWARD', status: 'DELIVERED', statusOccurredAt: at(10), destinationCity: 'Cairo', shippingFeeAmount: 60, linkedOrderId: 'o1', events: [], ...over });
const refused = (over: Partial<Leg> = {}) => leg({ status: 'DELIVERY_FAILED', events: [{ occurredAt: at(9), evidence: { exceptionReason: 'Customer refused' } }], ...over });
const back = (over: Partial<Leg> = {}) => leg({ kind: 'RETURN_TO_SENDER', status: 'RETURNED', statusOccurredAt: at(12), shippingFeeAmount: 40, destinationCity: null, ...over });
const run = (closed: { outgoing?: Leg[]; cameBack?: Leg[] }, all: Leg[]) => {
  const legsOf = new Map<string, Leg[]>();
  for (const l of all) if (l.linkedOrderId) legsOf.set(l.linkedOrderId, [...(legsOf.get(l.linkedOrderId) ?? []), l]);
  return closedParcels({ outgoing: closed.outgoing ?? [], cameBack: closed.cameBack ?? [], legsOf }, 'UTC');
};

describe('closedParcels', () => {
  it('counts a failed delivery whose return leg came back, with both fees, the city and the reason', () => {
    const f = refused(); const b = back();
    expect(run({ cameBack: [b] }, [f, b])).toEqual([{ date: '2026-12-12', status: 'RETURNED', city: 'Cairo', district: null, reasonText: 'Customer refused', sendFee: 60, returnFee: 40 }]);
  });

  it('counts one return once when the outgoing leg is marked RETURNED too', () => {
    const f = leg({ status: 'RETURNED' }); const b = back();
    const rows = run({ outgoing: [f], cameBack: [b] }, [f, b]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'RETURNED', sendFee: 60, returnFee: 40 });
  });

  it('keeps two refused parcels of one order apart', () => {
    const f1 = refused({ shippingFeeAmount: 60 }); const f2 = refused({ shippingFeeAmount: 75 }); const b1 = back(); const b2 = back();
    expect(run({ cameBack: [b1, b2] }, [f1, f2, b1, b2]).map((r) => r.sendFee)).toEqual([60, 75]);
  });

  it('leaves the send fee unknown when only the return leg is known, never 0', () => {
    const b = back({ linkedOrderId: null, destinationCity: 'Giza' });
    expect(run({ cameBack: [b] }, [])).toEqual([{ date: '2026-12-12', status: 'RETURNED', city: 'Giza', district: null, reasonText: null, sendFee: null, returnFee: 40 }]);
  });

  it('does not turn a delivered order into a return', () => {
    const f = leg({}); const b = back();
    expect(run({ outgoing: [f], cameBack: [b] }, [f, b]).map((r) => r.status)).toEqual(['DELIVERED']);
  });
});
