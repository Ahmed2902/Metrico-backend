/** Money given back on an order, worked out by hand. The TypeScript and the SQL rule are both held to these. */
interface Refund { money: number | null; shipping?: number | null; shippingTax?: number | null; lines?: Array<[subtotal: number | null, tax: number | null]> }
export const ORDER_REFUND_CASES: Array<{ name: string; taxesIncluded: boolean | null; refunds: Refund[]; expected: number | null }> = [
  { name: 'no refund', taxesIncluded: true, refunds: [], expected: 0 },
  { name: 'a goodwill amount', taxesIncluded: true, refunds: [{ money: 50 }], expected: 50 },
  { name: 'shipping only: our shipping is already without it', taxesIncluded: true, refunds: [{ money: 57, shipping: 57, shippingTax: 7 }], expected: 0 },
  { name: 'shipping with its tax on top', taxesIncluded: false, refunds: [{ money: 57, shipping: 50, shippingTax: 7 }], expected: 0 },
  { name: 'shipping and a goodwill amount in one refund', taxesIncluded: true, refunds: [{ money: 80, shipping: 57, shippingTax: 7 }], expected: 23 },
  { name: 'its shipping was never read', taxesIncluded: true, refunds: [{ money: 50, shipping: null, shippingTax: null }], expected: null },
  { name: 'its money was never read', taxesIncluded: true, refunds: [{ money: null }], expected: null },
  { name: 'more shipping than money does not fit', taxesIncluded: true, refunds: [{ money: 20, shipping: 57, shippingTax: 7 }], expected: null },
  { name: 'nobody knows whether the shipping tax is on top', taxesIncluded: null, refunds: [{ money: 57, shipping: 50, shippingTax: 7 }], expected: null },
  { name: 'the same without tax', taxesIncluded: null, refunds: [{ money: 57, shipping: 50, shippingTax: 0 }], expected: 7 },
  { name: 'a refund of no money without items', taxesIncluded: true, refunds: [{ money: 0, shipping: null }], expected: 0 },
  { name: 'an item came back and was paid out', taxesIncluded: true, refunds: [{ money: 114, lines: [[114, 14]] }], expected: 0 },
  { name: 'the item came back first and its money followed later: never counted twice', taxesIncluded: true, refunds: [{ money: 0, lines: [[114, 14]] }, { money: 114 }], expected: 0 },
  { name: 'the same with tax on top', taxesIncluded: false, refunds: [{ money: 0, lines: [[100, 14]] }, { money: 114 }], expected: 0 },
  { name: 'part of the item paid out later, and something extra', taxesIncluded: true, refunds: [{ money: 100, lines: [[114, 14]] }, { money: 34 }], expected: 20 },
  { name: 'a paid return and a goodwill amount beside it', taxesIncluded: true, refunds: [{ money: 114, lines: [[114, 14]] }, { money: 25 }], expected: 25 },
  { name: 'a return whose value is not known, beside a goodwill amount', taxesIncluded: true, refunds: [{ money: 114, lines: [[null, 14]] }, { money: 25 }], expected: null },
  { name: 'a return whose value is not known, alone, is the line’s own question', taxesIncluded: true, refunds: [{ money: 114, lines: [[null, null]] }], expected: 0 },
];
export const refundRow = (r: Refund) => ({
  totalRefunded: r.money, shippingSubtotal: r.shipping === undefined ? 0 : r.shipping, shippingTax: r.shippingTax === undefined ? (r.shipping === null ? null : 0) : r.shippingTax,
  lineItems: (r.lines ?? []).map(([subtotal, tax]) => ({ subtotal, tax })),
});
