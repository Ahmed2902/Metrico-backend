import { describe, expect, it } from 'vitest';

import { lineWorth } from '../../../../src/modules/shopify/order/line-value.js';
import { allocation } from './line-value.cases.js';

/**
 * Figures read from Shopify on 25 December 2026, order #1029 of the test store: its `suggestedRefund`, which answers with the same
 * `RefundLineItem` type Metrico imports. It is Shopify's calculation of a refund, not a stored refund. No tax; 10.00 off the order.
 */
const line = (originalTotal: string, discount: string, quantity: number, refunded: number, subtotal: string) =>
  lineWorth({
    quantity, currentQuantity: quantity - refunded, originalTotal, discountedTotal: originalTotal, totalDiscount: '0', discountAllocations: [allocation(discount)],
    refundLines: [{ quantity: refunded, subtotal, tax: '0.00' }], order: { currencyCode: 'EGP', taxesIncluded: false },
  }, false);

describe('Shopify’s own refund of a discounted order', () => {
  it.each([
    ['1 of the 3 of A', line('99.99', '7.15', 3, 1, '30.95'), '92.84', '30.95'],
    ['both of B', line('40.02', '2.85', 2, 2, '37.17'), '37.17', '37.17'],
    ['all 3 of A', line('99.99', '7.15', 3, 3, '92.84'), '92.84', '92.84'],
  ])('%s: the refund is after the discount on the whole order', (_name, worth, net, refunded) => {
    expect([worth.net?.toString(), worth.refunded?.toString()]).toEqual([net, refunded]);
  });
});
