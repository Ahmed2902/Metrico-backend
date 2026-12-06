import { describe, expect, it } from 'vitest';

import { deriveCourierRevenueEvidence } from '../../../src/modules/shipments/courier-revenue.js';
import { summariseCourierOutcomes, type OutcomeOrder, type OutcomeShipment } from '../../../src/modules/shipments/courier-outcomes.js';

const T0 = new Date('2026-03-01T10:00:00Z');
const days = (n: number) => new Date(T0.getTime() + n * 86_400_000);
const ship = (over: Partial<OutcomeShipment> = {}): OutcomeShipment => ({
  kind: 'FORWARD', status: 'DELIVERED', statusOccurredAt: days(3), everDelivered: true, deliveredAt: days(3), codAmount: 500, currencyCode: 'EGP', ...over,
});
const order = (id: string, shipments: OutcomeShipment[], over: Partial<OutcomeOrder> = {}): OutcomeOrder => ({
  orderId: id, orderCreatedAt: T0, regionKey: 'EG-C', regionName: 'Cairo', products: [{ productId: 'p1', title: 'Shirt' }], shipments, ...over,
});
const returned = (): OutcomeShipment => ship({ status: 'RETURNED', everDelivered: false, deliveredAt: null, statusOccurredAt: days(6) });
const inTransit = (): OutcomeShipment => ship({ status: 'IN_TRANSIT', everDelivered: false, deliveredAt: null, statusOccurredAt: days(1) });

describe('courier outcomes (AHM-213)', () => {
  it('counts the funnel and rates from final orders only', () => {
    const out = summariseCourierOutcomes([
      order('a', [ship()]),
      order('b', [ship()]),
      order('c', [ship()]),
      order('d', [returned()]),
      order('e', [inTransit()]),
      order('f', []),
    ]);
    expect(out.funnel).toMatchObject({ DELIVERED: 3, RETURNED: 1, IN_PROGRESS: 1, NO_SHIPMENT: 1 });
    expect(out.final).toBe(4);
    expect(out.deliveryRate).toEqual({ state: 'AVAILABLE', value: 0.75, of: 4 });
    expect(out.returnToOriginRate).toEqual({ state: 'AVAILABLE', value: 0.25, of: 4 });
    expect(out.postDeliveryReturnRate.value).toBe(0);
  });

  it('a delivered order the customer sent back counts as a post-delivery return, not a delivery', () => {
    const back = ship({ kind: 'CUSTOMER_RETURN', status: 'RETURNED', everDelivered: false, deliveredAt: null, statusOccurredAt: days(9) });
    const out = summariseCourierOutcomes([order('a', [ship(), back])]);
    expect(out.returnedAfterDelivery).toBe(1);
    expect(out.delivered).toBe(0);
    expect(out.postDeliveryReturnRate).toEqual({ state: 'AVAILABLE', value: 1, of: 1 });
  });

  it('no final orders means no rate, not zero', () => {
    const out = summariseCourierOutcomes([order('a', [inTransit()])]);
    expect(out.deliveryRate).toEqual({ state: 'NO_FINAL_ORDERS', value: null, of: 0 });
    expect(out.averageDeliveryDays).toMatchObject({ state: 'NO_DELIVERED_ORDERS', value: null });
    expect(summariseCourierOutcomes([]).deliveryRate.value).toBeNull();
  });

  it('average delivery days uses delivered orders with a date and reports the rest', () => {
    const out = summariseCourierOutcomes([
      order('a', [ship({ statusOccurredAt: days(2) })]),
      order('b', [ship({ statusOccurredAt: days(5) })]),
      order('c', [ship({ statusOccurredAt: null })]),
    ]);
    expect(out.averageDeliveryDays).toEqual({ state: 'AVAILABLE', value: 3.5, sample: 2, withoutDates: 1 });
  });

  it('groups by region and product, flags low samples, keeps unknown region as its own group', () => {
    const rows = [
      ...Array.from({ length: 6 }, (_, i) => order(`c${i}`, [i < 4 ? ship() : returned()])),
      order('x', [ship()], { regionKey: null, regionName: null }),
    ];
    const out = summariseCourierOutcomes(rows);
    const cairo = out.byRegion.find((g) => g.key === 'EG-C')!;
    expect(cairo).toMatchObject({ label: 'Cairo', orders: 6, delivered: 4, returnedToOrigin: 2, lowSample: false });
    expect(cairo.deliveryRate.value).toBeCloseTo(4 / 6);
    const unknown = out.byRegion.find((g) => g.key === 'UNKNOWN')!;
    expect(unknown).toMatchObject({ label: 'Unknown region', lowSample: true });
    expect(out.byProduct[0]).toMatchObject({ key: 'p1', label: 'Shirt', orders: 7 });
  });

  it('cash at risk sums live undelivered cash on delivery per currency and counts unknowns instead of guessing', () => {
    const out = summariseCourierOutcomes([
      order('a', [inTransit()]),
      order('b', [{ ...inTransit(), codAmount: 250 }]),
      order('c', [{ ...inTransit(), codAmount: null }]),
      order('d', [{ ...inTransit(), currencyCode: null }]),
      order('e', [{ ...inTransit(), currencyCode: 'USD', codAmount: 10 }]),
      order('f', [ship()]),
    ]);
    expect(out.cashAtRisk).toEqual({
      byCurrency: [{ currencyCode: 'EGP', amount: 750 }, { currencyCode: 'USD', amount: 10 }],
      shipmentsWithoutAmount: 1,
      shipmentsWithoutCurrency: 1,
    });
  });

  it('agrees with the revenue evidence Money uses for the same orders', () => {
    const combos = [[ship()], [returned()], [inTransit()], [ship(), ship()], [ship(), inTransit()], []];
    const orders = combos.map((s, i) => order(`o${i}`, s));
    const out = summariseCourierOutcomes(orders);
    const evidence = combos.filter((s) => s.length > 0).map((s) => deriveCourierRevenueEvidence(s));
    expect(out.delivered).toBe(evidence.filter((e) => e.verifiedOutcome === 'DELIVERED').length);
    expect(out.returnedToOrigin).toBe(evidence.filter((e) => e.verifiedOutcome === 'FAILED').length);
  });
});
