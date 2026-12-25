/**
 * Hand-worked cases for the value of an order line (docs/ORDER_DISCOUNTS.md). The TypeScript rule and the SQL fragment both run
 * through this one table, so they cannot drift apart. The arithmetic is worked by hand in the comments; nothing here is computed.
 */
export const allocation = (amount: unknown, currencyCode: unknown = 'EGP') => ({
  allocatedAmountSet: { shopMoney: { amount, currencyCode }, presentmentMoney: { amount: '1.00', currencyCode: 'USD' } },
});

export interface LineCase {
  name: string;
  originalTotal: string | null;
  discountedTotal: string | null;
  totalDiscount: string | null;
  discountAllocations: unknown;
  quantity: number;
  currentQuantity: number;
  refunds: Array<{ quantity: number; subtotal: string | null }>;
  /** After discounts. */
  net: string | null;
  /** What refunds took back. Null when the net or the refund cannot be read. */
  refunded: string | null;
}

const line = (c: Partial<LineCase> & Pick<LineCase, 'name' | 'net'>): LineCase => ({
  originalTotal: '200.00', discountedTotal: '200.00', totalDiscount: '0.00', discountAllocations: [], quantity: 2, currentQuantity: 2, refunds: [],
  refunded: c.net === null ? null : '0', ...c,
});

export const LINE_CASES: LineCase[] = [
  line({ name: 'no discount', net: '200' }),
  // 200 - 30 = 170. Shopify's own line total already shows this one.
  line({ name: 'line discount', discountedTotal: '170.00', totalDiscount: '30.00', discountAllocations: [allocation('30.00')], net: '170' }),
  // 200 - 40 = 160. Shopify's line total still says 200: this is the bug.
  line({ name: 'whole-order automatic discount', discountAllocations: [allocation('40.00')], net: '160' }),
  // withCodeDiscounts makes Shopify's line total 180, the allocation holds the same 20: 200 - 20 = 180.
  line({ name: 'whole-order code', discountedTotal: '180.00', discountAllocations: [allocation('20.00')], net: '180' }),
  // 200 - 30 (line) - 17 (its share of 10% off the order) = 153.
  line({ name: 'line discount and whole-order code together', discountedTotal: '153.00', totalDiscount: '30.00', discountAllocations: [allocation('30.00'), allocation('17.00')], net: '153' }),
  // 200 - 200 = 0: a real, known zero.
  line({ name: '100% off', discountedTotal: '0.00', totalDiscount: '200.00', discountAllocations: [allocation('200.00')], net: '0' }),
  line({ name: 'a free line', originalTotal: '0.00', discountedTotal: '0.00', net: '0' }),
  // 2 units worth 160; one comes back for 80. 160 - 80 = 80 left.
  line({ name: 'partial refund', discountAllocations: [allocation('40.00')], currentQuantity: 1, refunds: [{ quantity: 1, subtotal: '80.00' }], net: '160', refunded: '80' }),
  // Both units come back for 160: 0 left.
  line({ name: 'full refund', discountAllocations: [allocation('40.00')], currentQuantity: 0, refunds: [{ quantity: 2, subtotal: '160.00' }], net: '160', refunded: '160' }),
  // 100 - 33.33 = 66.67. Three units back one by one at 22.22 = 66.66; the missing cent is rounding, so 0 left.
  line({ name: 'full refund one cent short', originalTotal: '100.00', discountedTotal: '100.00', discountAllocations: [allocation('33.33')], quantity: 3, currentQuantity: 0,
    refunds: [{ quantity: 1, subtotal: '22.22' }, { quantity: 1, subtotal: '22.22' }, { quantity: 1, subtotal: '22.22' }], net: '66.67', refunded: '66.67' }),
  // Three rows at 22.23 = 66.69, two cents over 66.67 with three allowed: 0 left.
  line({ name: 'full refund two cents over in three rows', originalTotal: '100.00', discountedTotal: '100.00', discountAllocations: [allocation('33.33')], quantity: 3, currentQuantity: 0,
    refunds: [{ quantity: 1, subtotal: '22.23' }, { quantity: 1, subtotal: '22.23' }, { quantity: 1, subtotal: '22.23' }], net: '66.67', refunded: '66.67' }),
  // One row, 160.02 against 160: two cents over with one allowed. Not rounding.
  line({ name: 'full refund two cents over in one row', discountAllocations: [allocation('40.00')], currentQuantity: 0, refunds: [{ quantity: 2, subtotal: '160.02' }], net: '160', refunded: null }),
  // The case that would prove the refund assumption wrong: 200 back on a line worth 160. Unknown, not capped.
  line({ name: 'full refund before the order discount', discountAllocations: [allocation('40.00')], currentQuantity: 0, refunds: [{ quantity: 2, subtotal: '200.00' }], net: '160', refunded: null }),
  // One of two units back for 170, more than the whole line (160).
  line({ name: 'partial refund above the whole line', discountAllocations: [allocation('40.00')], currentQuantity: 1, refunds: [{ quantity: 1, subtotal: '170.00' }], net: '160', refunded: null }),
  // Exchanged goods: both units back for nothing. 160 - 0: the money was kept.
  line({ name: 'full return refunded at zero', discountAllocations: [allocation('40.00')], currentQuantity: 0, refunds: [{ quantity: 2, subtotal: '0.00' }], net: '160', refunded: '0' }),
  line({ name: 'a refund with no value', currentQuantity: 1, refunds: [{ quantity: 1, subtotal: null }], net: '200', refunded: null }),
  // A free line sent back for nothing: 0 of 0.
  line({ name: '100% off and returned', discountedTotal: '0.00', totalDiscount: '200.00', discountAllocations: [allocation('200.00')], currentQuantity: 0, refunds: [{ quantity: 2, subtotal: '0.00' }], net: '0', refunded: '0' }),
  line({ name: 'missing price', originalTotal: null, net: null }),
  line({ name: 'negative price', originalTotal: '-1.00', discountedTotal: '-1.00', net: null }),
  line({ name: 'allocations missing', discountAllocations: null, net: null }),
  line({ name: 'allocations not a list', discountAllocations: { allocatedAmountSet: {} }, net: null }),
  line({ name: 'allocations as text', discountAllocations: 'none', net: null }),
  line({ name: 'an entry without an amount', discountAllocations: [allocation('10.00'), {}], net: null }),
  line({ name: 'an entry that is not an object', discountAllocations: [7], net: null }),
  line({ name: 'an entry that is null', discountAllocations: [null], net: null }),
  line({ name: 'negative amount', discountAllocations: [allocation('-10.00')], net: null }),
  line({ name: 'amount as text', discountAllocations: [allocation('ten')], net: null }),
  line({ name: 'amount with an exponent', discountAllocations: [allocation('1e1')], net: null }),
  line({ name: 'NaN amount', discountAllocations: [allocation('NaN')], net: null }),
  line({ name: 'empty amount', discountAllocations: [allocation('')], net: null }),
  line({ name: 'amount with a line break', discountAllocations: [allocation('10.00\n')], net: null }),
  line({ name: 'amount as a JSON number', discountAllocations: [allocation(10)], net: null }),
  line({ name: 'another currency', discountAllocations: [allocation('10.00', 'USD')], net: null }),
  line({ name: 'no currency', discountAllocations: [allocation('10.00', null)], net: null }),
  // 120 + 90 = 210 > 200.
  line({ name: 'more discount than price', discountAllocations: [allocation('120.00'), allocation('90.00')], net: null }),
  line({ name: 'empty list beside a line discount', totalDiscount: '30.00', discountedTotal: '170.00', net: null }),
  line({ name: 'empty list beside a lower line total', discountedTotal: '180.00', net: null }),
];
