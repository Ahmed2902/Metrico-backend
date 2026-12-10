import { describe, expect, it } from 'vitest';

import { isMoneyFinding } from '../../../src/modules/stores/index.js';
import { courierProductFindingDrafts } from '../../../src/modules/shipments/courier-product-findings.js';
import { summariseCourierOutcomes, type OutcomeOrder, type OutcomeShipment } from '../../../src/modules/shipments/courier-outcomes.js';

const T0 = new Date('2026-03-01T10:00:00Z');
const ship = (over: Partial<OutcomeShipment> = {}): OutcomeShipment => ({
  kind: 'FORWARD', status: 'DELIVERED', statusOccurredAt: T0, everDelivered: true, deliveredAt: T0, codAmount: 500, currencyCode: 'EGP', shippingFee: 40, ...over,
});
const refused = (): OutcomeShipment[] => [ship({ status: 'RETURNED', everDelivered: false, deliveredAt: null, shippingFee: 40 }), ship({ kind: 'RETURN_TO_SENDER', status: 'RETURNED', everDelivered: false, deliveredAt: null, shippingFee: 35 })];
const order = (id: string, productId: string, shipments: OutcomeShipment[]): OutcomeOrder => ({ orderId: id, orderCreatedAt: T0, regionKey: 'EG-C', regionName: 'Cairo', products: [{ productId, title: `Product ${productId}` }], shipments });

/** Product a: 20 orders, 1 refused. Product b: 20 orders, 8 refused. */
function orders(over: { bRefused?: number; bFeeMissing?: boolean } = {}): OutcomeOrder[] {
  const bRefused = over.bRefused ?? 8;
  return [
    ...Array.from({ length: 20 }, (_, i) => order(`a${i}`, 'a', i < 1 ? refused() : [ship()])),
    ...Array.from({ length: 20 }, (_, i) => order(`b${i}`, 'b', i < bRefused ? (over.bFeeMissing && i === 0 ? [ship({ status: 'RETURNED', everDelivered: false, deliveredAt: null, shippingFee: null }), ...refused().slice(1)] : refused()) : [ship()])),
  ];
}
const input = (list: OutcomeOrder[]) => ({ range: { from: '2026-01-01', to: '2026-03-01' }, currency: 'EGP', summary: summariseCourierOutcomes(list) });

describe('courier fees on refused orders (AHM-266)', () => {
  it('adds up what the courier charged on the parcels that came back, by product', () => {
    const out = summariseCourierOutcomes(orders());
    const b = out.byProduct.find((g) => g.key === 'b')!;
    expect(b.refusalFees).toEqual({ byCurrency: [{ currencyCode: 'EGP', amount: 8 * 75 }], parcelsWithoutFee: 0 });
    expect(out.byProduct.find((g) => g.key === 'a')!.refusalFees.byCurrency).toEqual([{ currencyCode: 'EGP', amount: 75 }]);
  });

  it('shares an order of two products between them, and counts a parcel with no fee as missing, not as free', () => {
    const two: OutcomeOrder = { ...order('x', 'a', refused()), products: [{ productId: 'a', title: 'A' }, { productId: 'b', title: 'B' }] };
    const out = summariseCourierOutcomes([two, order('y', 'a', [ship({ status: 'RETURNED', everDelivered: false, deliveredAt: null, shippingFee: null })])]);
    expect(out.byProduct.find((g) => g.key === 'b')!.refusalFees).toEqual({ byCurrency: [{ currencyCode: 'EGP', amount: 37.5 }], parcelsWithoutFee: 0 });
    expect(out.byProduct.find((g) => g.key === 'a')!.refusalFees).toEqual({ byCurrency: [{ currencyCode: 'EGP', amount: 37.5 }], parcelsWithoutFee: 1 });
  });
});

describe('courierProductFindingDrafts (AHM-266)', () => {
  it('names the product refused far more than the store average, with the rate, the average and the fees', () => {
    const drafts = courierProductFindingDrafts(input(orders()));
    expect(drafts).toHaveLength(1);
    const draft = drafts[0]!;
    expect(draft).toMatchObject({ ruleId: 'delivery_product_refusal_loss', entityType: 'PRODUCT', entityId: 'b', severity: 'HIGH', title: 'Product b is refused 40% of the time' });
    // 9 refused of 40 finished across the store (22.5%).
    expect(draft.summary).toContain('8 of 20 finished orders');
    expect(draft.summary).toContain('23% across the store');
    expect(draft.summary).toContain('600 EGP');
    expect(draft.evidence).toMatchObject({ refusalRate: 0.4, courierFeesPaid: 600, finalOrders: 20, refusedOrders: 8 });
    expect(draft.limitations.map((l) => l.code)).toEqual(['REFUSAL_REASON_UNKNOWN']);
  });

  it('says the fees are a minimum when a refused parcel has no fee', () => {
    const draft = courierProductFindingDrafts(input(orders({ bFeeMissing: true })))[0]!;
    expect(draft.limitations.map((l) => l.code)).toContain('REFUSAL_FEES_PARTIAL');
    expect(draft.summary).toContain('or more');
  });

  it('stays quiet when the store has too few finished orders, or the product is not far above the average', () => {
    expect(courierProductFindingDrafts(input(orders().slice(30)))).toEqual([]);
    // Everything refused about equally: nothing stands out.
    const even = [...Array.from({ length: 20 }, (_, i) => order(`a${i}`, 'a', i < 4 ? refused() : [ship()])), ...Array.from({ length: 20 }, (_, i) => order(`b${i}`, 'b', i < 5 ? refused() : [ship()]))];
    expect(courierProductFindingDrafts(input(even))).toEqual([]);
  });

  it('is a medium finding below 30%', () => {
    expect(courierProductFindingDrafts(input(orders({ bRefused: 5 })))[0]).toMatchObject({ severity: 'MEDIUM' });
  });

  it('is a finding about money, so a Viewer never sees the fees in its words', () => {
    const draft = courierProductFindingDrafts(input(orders()))[0]!;
    expect(isMoneyFinding({ ruleId: draft.ruleId, area: 'DELIVERY', category: draft.category })).toBe(true);
  });
});
