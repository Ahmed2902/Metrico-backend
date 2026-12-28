import { describe, expect, it } from 'vitest';

import { resolveLineEconomics, type LineInput, type OrderEconomicsInput, type RefundLineInput } from '../../../src/modules/costs/line-economics.js';
import { FXT_CST_001 } from '../../fixtures/cost-inventory.js';

const refund = (over: Partial<RefundLineInput> = {}): RefundLineInput => ({ refundId: 'r1', quantity: 1, subtotal: 100, tax: 0, restocked: true, restockType: 'RETURN', ...over });
const line = (over: Partial<LineInput> = {}): LineInput => ({
  lineId: 'l1',
  productId: 'p1',
  variantId: 'v1',
  title: 'Tee',
  sku: 'TEE',
  quantity: 2,
  currentQuantity: 2,
  originalTotal: 400,
  netTotal: 360,
  unitCost: 70,
  costSource: 'SHOPIFY',
  costVersionId: 'cv1',
  refunds: [],
  ...over,
});
const order = (over: Partial<OrderEconomicsInput> = {}): OrderEconomicsInput => ({
  orderId: 'o1',
  currency: 'EGP',
  cancelledAt: null,
  fulfillmentStatus: 'FULFILLED',
  lines: [line()],
  refundsWithoutLines: [],
  ...over,
});
const one = (o: OrderEconomicsInput) => resolveLineEconomics(o).lines[0]!;

describe('product net revenue and COGS reversals (AHM-183)', () => {
  describe('net revenue (REV-07, REV-08)', () => {
    it('is the line after discounts without tax, with gross and discounts shown', () => {
      const l = one(order());
      expect(l.revenue).toMatchObject({ status: 'KNOWN', gross: 400, discounts: 40, afterDiscounts: 360, refunded: 0, net: 360, tax: null, basis: 'DISCOUNTED_TOTAL_EX_TAX' });
      expect(l.rules).toEqual(expect.arrayContaining(['REV-07', 'REV-08']));
    });
    it('subtracts the exact refunded subtotal of a partial refund', () => {
      const l = one(order({ lines: [line({ currentQuantity: 1, refunds: [refund({ subtotal: 180 })] })] }));
      expect(l.revenue).toMatchObject({ refunded: 180, net: 180 });
    });
    it('adds up split refunds on the same line', () => {
      const l = one(order({ lines: [line({ currentQuantity: 0, refunds: [refund({ refundId: 'r1', subtotal: 180 }), refund({ refundId: 'r2', subtotal: 180 })] })] }));
      expect(l.revenue).toMatchObject({ refunded: 360, net: 0 });
      expect(l.units).toMatchObject({ refunded: 2, restocked: 2, net: 0 });
    });
    it('is Unknown when a refund line has no subtotal (not zero)', () => {
      const l = one(order({ lines: [line({ currentQuantity: 1, refunds: [refund({ subtotal: null })] })] }));
      expect(l.revenue).toMatchObject({ status: 'UNKNOWN', net: null, reason: 'REFUND_VALUE_UNKNOWN' });
    });
    it('is Unknown without a line total', () => {
      expect(one(order({ lines: [line({ netTotal: null })] })).revenue).toMatchObject({ status: 'UNKNOWN', reason: 'NO_LINE_TOTAL' });
    });
    it('a cancelled order has no product revenue', () => {
      expect(one(order({ cancelledAt: new Date(), fulfillmentStatus: 'UNFULFILLED' })).revenue).toMatchObject({ net: 0, reason: 'ORDER_CANCELLED' });
    });
  });

  describe('with the order-discount-net switch on (docs/ORDER_DISCOUNTS.md)', () => {
    const on = (over: Partial<LineInput>) => one(order({ discountNet: true, lines: [line({ netTotal: 160, originalTotal: 200, ...over })] })).revenue;
    it('gross less discounts less refunds is the net', () => {
      // 200 - 40 = 160, one of two units back for 80.
      expect(on({ currentQuantity: 1, refunds: [refund({ subtotal: 80 })] })).toMatchObject({ gross: 200, discounts: 40, afterDiscounts: 160, refunded: 80, net: 80 });
    });
    it('a full refund within a cent a row comes to exactly 0, over or under', () => {
      for (const subtotal of [159.99, 160, 160.01]) expect(on({ currentQuantity: 0, refunds: [refund({ quantity: 2, subtotal })] })).toMatchObject({ status: 'KNOWN', refunded: 160, net: 0 });
    });
    it('a refund above the net is unknown, not capped, for all units or some', () => {
      expect(on({ currentQuantity: 0, refunds: [refund({ quantity: 2, subtotal: 200 })] })).toMatchObject({ status: 'UNKNOWN', refunded: null, net: null, reason: 'UNREADABLE_LINES' });
      expect(on({ currentQuantity: 1, refunds: [refund({ subtotal: 170 })] })).toMatchObject({ status: 'UNKNOWN', net: null, reason: 'UNREADABLE_LINES' });
    });
    it('an unreadable line is unknown; a cancelled order still has no revenue', () => {
      expect(on({ netTotal: null })).toMatchObject({ status: 'UNKNOWN', net: null, reason: 'UNREADABLE_LINES' });
      expect(one(order({ discountNet: true, cancelledAt: new Date(), lines: [line({ netTotal: null })] })).revenue).toMatchObject({ net: 0, reason: 'ORDER_CANCELLED' });
    });
    it('switched off, the refund is subtracted as it is', () => {
      expect(one(order({ lines: [line({ netTotal: 160, currentQuantity: 0, refunds: [refund({ quantity: 2, subtotal: 200 })] })] })).revenue).toMatchObject({ status: 'KNOWN', refunded: 200, net: -40 });
    });
    it('keeps the revenue of units removed without a refund and only flags them (today\'s behaviour, its own issue)', () => {
      const l = one(order({ discountNet: true, lines: [line({ netTotal: 160, originalTotal: 200, currentQuantity: 1 })] }));
      expect(l.revenue.net).toBe(160);
      expect(l.flags).toContain('CURRENT_QUANTITY_MISMATCH');
    });
  });

  describe('COGS reversal (REV-14)', () => {
    it('reverses only the units Shopify confirms restocked', () => {
      const l = one(order({ lines: [line({ currentQuantity: 0, refunds: [refund({ quantity: 1, restocked: true }), refund({ refundId: 'r2', quantity: 1, restocked: false, restockType: 'NO_RESTOCK' })] })] }));
      expect(l.cogs).toMatchObject({ status: 'KNOWN', sold: 140, reversed: 70, net: 70, reversedUnits: 1 });
    });
    it('a refund that is not restocked keeps COGS', () => {
      const l = one(order({ lines: [line({ currentQuantity: 1, refunds: [refund({ restocked: false, restockType: 'NO_RESTOCK' })] })] }));
      expect(l.cogs).toMatchObject({ reversed: 0, net: 140 });
    });
    it('units cancelled before fulfilment reverse fully', () => {
      const l = one(order({ cancelledAt: new Date(), fulfillmentStatus: 'UNFULFILLED' }));
      expect(l.cogs).toMatchObject({ sold: 140, reversed: 140, net: 0 });
      expect(l.units.cancelledBeforeFulfilment).toBe(2);
    });
    it('a cancelled order that already shipped keeps COGS', () => {
      const l = one(order({ cancelledAt: new Date(), fulfillmentStatus: 'FULFILLED' }));
      expect(l.cogs).toMatchObject({ reversed: 0, net: 140 });
    });
    it('a restocked refund on a cancelled-unfulfilled order is not reversed twice', () => {
      const l = one(order({ cancelledAt: new Date(), fulfillmentStatus: 'UNFULFILLED', lines: [line({ currentQuantity: 0, refunds: [refund({ quantity: 2, restockType: 'CANCEL' })] })] }));
      expect(l.cogs).toMatchObject({ reversed: 140, net: 0, reversedUnits: 2 });
    });
    it('a courier-confirmed restocked return uses the same reversal; one not restocked does not', () => {
      const restocked = one(order({ courierReturns: [{ lineId: 'l1', quantity: 1, restocked: true }] }));
      expect(restocked.cogs).toMatchObject({ reversed: 70, net: 70 });
      const notRestocked = one(order({ courierReturns: [{ lineId: 'l1', quantity: 1, restocked: false }] }));
      expect(notRestocked.cogs).toMatchObject({ reversed: 0, net: 140 });
    });
    it('is Unknown, not zero, when the unit cost is unknown (REV-15)', () => {
      const l = one(order({ lines: [line({ unitCost: null, costSource: null })] }));
      expect(l.cogs).toMatchObject({ status: 'UNKNOWN', net: null, reason: 'NO_COST' });
      expect(resolveLineEconomics(order({ lines: [line({ unitCost: null })] })).totals.cogs).toMatchObject({ status: 'INCOMPLETE', net: null });
    });
    it('reverses at the cost version of the original sale (the unit cost passed in)', () => {
      const l = one(order({ lines: [line({ unitCost: 55, costVersionId: 'old-version', currentQuantity: 1, refunds: [refund()] })] }));
      expect(l.cogs).toMatchObject({ reversed: 55, versionId: 'old-version' });
    });
  });

  describe('no double deduction (COM-11)', () => {
    it('counts refund rows once and only cross-checks currentQuantity', () => {
      const ok = one(order({ lines: [line({ currentQuantity: 1, refunds: [refund()] })] }));
      expect(ok.units).toMatchObject({ sold: 2, refunded: 1, net: 1 });
      expect(ok.flags).toEqual([]);
      const off = one(order({ lines: [line({ currentQuantity: 0, refunds: [refund()] })] }));
      expect(off.flags).toContain('CURRENT_QUANTITY_MISMATCH');
      expect(off.units.net).toBe(1);
    });
    it('flags a refund of more units than were sold and never reverses more than sold', () => {
      const l = one(order({ lines: [line({ currentQuantity: 0, refunds: [refund({ quantity: 3 })] })] }));
      expect(l.flags).toContain('REFUND_EXCEEDS_SOLD');
      expect(l.cogs).toMatchObject({ reversed: 140, reversedUnits: 2 });
    });
  });

  describe('unattributable refunds (REV-09)', () => {
    it('a refund with money and no lines is listed, not spread over products', () => {
      const r = resolveLineEconomics(order({ refundsWithoutLines: [{ refundId: 'rx', amount: 120 }] }));
      expect(r.unallocatedRefunds).toEqual([{ refundId: 'rx', amount: 120 }]);
      expect(r.flags).toContain('UNALLOCATED_REFUND');
      expect(r.lines[0]!.revenue.net).toBe(360);
      expect(r.totals.revenue).toMatchObject({ status: 'INCOMPLETE', net: null, knownSubtotal: 360 });
    });
    it('once its amount is known, the order counts it and no product does', () => {
      const r = resolveLineEconomics(order({ refundsWithoutLines: [{ refundId: 'rx', amount: 120 }], refundedOnOrder: 100 }));
      expect(r.refundedOnOrder).toBe(100);
      expect(r.lines[0]!.revenue.net).toBe(360);
      expect(r.totals.revenue).toMatchObject({ status: 'KNOWN', net: 260, unknownLines: 0 });
    });
    it('a cancelled order has no sale it could come off', () => {
      const r = resolveLineEconomics(order({ cancelledAt: new Date('2026-03-02T00:00:00Z'), refundsWithoutLines: [{ refundId: 'rx', amount: 120 }], refundedOnOrder: 120 }));
      expect(r.refundedOnOrder).toBe(0);
      expect(r.totals.revenue.net).toBe(0);
    });
    it('a zero-value refund without lines is not a gap', () => {
      expect(resolveLineEconomics(order({ refundsWithoutLines: [{ refundId: 'rx', amount: 0 }] })).flags).toEqual([]);
    });
  });

  describe('exchanges (REV-12, REV-13)', () => {
    it('counts COGS once per unit across sale, return and exchange, with no double revenue', () => {
      // Sold 1 unit (cost 300), the customer returns it (restocked), and gets a replacement (cost 320) with a 50 top-up.
      const r = resolveLineEconomics(
        order({
          lines: [line({ quantity: 1, currentQuantity: 0, originalTotal: 500, netTotal: 500, unitCost: 300, refunds: [refund({ quantity: 1, subtotal: 0, tax: 0 })] })],
          exchanges: [{ returnedLineId: 'l1', replacementVariantId: 'v2', title: 'Tee L', quantity: 1, unitCost: 320, replacementValue: 50, valueSource: 'SHOPIFY_TRANSACTION' }],
        }),
      );
      // Original unit: 300 sold, 300 reversed. Replacement unit: 320. Net COGS is 320: one unit in the customer's hands.
      expect(r.lines[0]!.cogs).toMatchObject({ sold: 300, reversed: 300, net: 0 });
      expect(r.exchanges[0]!.cogs.amount).toBe(320);
      expect(r.totals.cogs).toMatchObject({ status: 'KNOWN', net: 320 });
      // Revenue: the original 500 (refunded 0 because the refund line carried no money) plus only the 50 Shopify took.
      expect(r.totals.revenue).toMatchObject({ status: 'KNOWN', net: 550 });
    });
    it('flags a missing replacement transaction and invents no value', () => {
      const r = resolveLineEconomics(order({ exchanges: [{ returnedLineId: 'l1', replacementVariantId: 'v2', title: null, quantity: 1, unitCost: 100, replacementValue: null, valueSource: null }] }));
      expect(r.exchanges[0]).toMatchObject({ revenue: { status: 'UNKNOWN', amount: null }, flags: ['REPLACEMENT_VALUE_MISSING'] });
      expect(r.totals.revenue.status).toBe('INCOMPLETE');
    });
    it('a replacement value that did not come from a Shopify transaction is not trusted', () => {
      const r = resolveLineEconomics(order({ exchanges: [{ returnedLineId: null, replacementVariantId: null, title: null, quantity: 1, unitCost: 100, replacementValue: 80, valueSource: null }] }));
      expect(r.exchanges[0]!.revenue).toEqual({ status: 'UNKNOWN', amount: null, source: null });
    });
    it('an unknown replacement cost keeps COGS Unknown', () => {
      const r = resolveLineEconomics(order({ exchanges: [{ returnedLineId: null, replacementVariantId: 'v2', title: null, quantity: 1, unitCost: null, replacementValue: 20, valueSource: 'SHOPIFY_TRANSACTION' }] }));
      expect(r.exchanges[0]!.flags).toContain('REPLACEMENT_COST_UNKNOWN');
      expect(r.totals.cogs.status).toBe('INCOMPLETE');
    });
  });
});


describe('FXT-CST-001 return and cancellation COGS cases agree with the engine (REV-14)', () => {
  // The on-hand change in these fixtures belongs to the inventory engine (AHM-196); only the COGS facts are asserted here.
  const cases = FXT_CST_001.filter((f) => ['return-confirmed-not-restocked-keeps-cogs', 'return-confirmed-and-restocked-reverses-cogs', 'unfulfilled-cancellation-reverses-cogs'].includes(f.caseKey));

  it('covers all three cases in both courier modes', () => {
    expect(cases).toHaveLength(6);
  });

  it.each(cases.map((c) => [c.fixtureId, c] as const))('%s', (_id, fixture) => {
    const facts = fixture.facts as { unitCost: number; quantity: number; shopifyRestock?: boolean; cancelled?: boolean; fulfilled?: boolean; returnEvidence?: string };
    const isCourier = facts.returnEvidence === 'BOSTA_CUSTOMER_RETURN';
    const cancelled = facts.cancelled === true;
    const returned = facts.shopifyRestock !== undefined;
    const result = resolveLineEconomics({
      orderId: 'o',
      currency: 'EGP',
      cancelledAt: cancelled ? new Date() : null,
      fulfillmentStatus: cancelled ? 'UNFULFILLED' : 'FULFILLED',
      refundsWithoutLines: [],
      lines: [
        {
          lineId: 'l1',
          productId: null,
          variantId: 'v1',
          title: 'x',
          sku: null,
          quantity: facts.quantity,
          currentQuantity: returned ? 0 : facts.quantity,
          originalTotal: null,
          netTotal: null,
          unitCost: facts.unitCost,
          costSource: 'SHOPIFY',
          costVersionId: null,
          refunds: returned && !isCourier ? [{ refundId: 'r', quantity: facts.quantity, subtotal: 0, tax: 0, restocked: facts.shopifyRestock === true, restockType: facts.shopifyRestock ? 'RETURN' : 'NO_RESTOCK' }] : [],
        },
      ],
      courierReturns: returned && isCourier ? [{ lineId: 'l1', quantity: facts.quantity, restocked: facts.shopifyRestock === true }] : [],
    });
    const cogs = result.lines[0]!.cogs;
    const expected = fixture.expected as { cogsReversed: number; cogsRemaining?: number };
    expect(cogs.reversed).toBe(expected.cogsReversed);
    if (expected.cogsRemaining !== undefined) expect(cogs.net).toBe(expected.cogsRemaining);
  });
});
