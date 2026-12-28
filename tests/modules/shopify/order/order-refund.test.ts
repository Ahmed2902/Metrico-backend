import { describe, expect, it } from 'vitest';
import { orderRefund } from '../../../../src/modules/shopify/order/order-refund.js';
import { refundedShippingOf } from '../../../../src/modules/shopify/order/shopify-order.tax-fields.js';
import { ORDER_REFUND_CASES, refundRow } from './order-refund.cases.js';

describe('money given back on an order without naming a product', () => {
  it.each(ORDER_REFUND_CASES)('$name', (c) => {
    expect(orderRefund({ taxesIncluded: c.taxesIncluded, refunds: c.refunds.map(refundRow) })).toBe(c.expected);
  });
});

describe('the shipping of a refund, as Shopify sends it', () => {
  const bag = (amount: string, currencyCode = 'EGP') => ({ shopMoney: { amount, currencyCode } });
  const of = (nodes: object[], hasNextPage = false) => refundedShippingOf({ nodes, pageInfo: { hasNextPage } } as never, 'EGP');
  it('adds up the lines', () => {
    expect(of([])).toEqual({ subtotal: '0', tax: '0' });
    expect(of([{ subtotalAmountSet: bag('57.00'), taxAmountSet: bag('7.00') }, { subtotalAmountSet: bag('3.5'), taxAmountSet: bag('0') }])).toEqual({ subtotal: '60.5', tax: '7' });
  });
  it('is not read, never 0, when a part is missing', () => {
    expect(refundedShippingOf(undefined, 'EGP')).toBeNull();
    expect(of([], true)).toBeNull();
    expect(of([{ taxAmountSet: bag('7.00') }])).toBeNull();
    expect(of([{ subtotalAmountSet: bag('57.00', 'USD'), taxAmountSet: bag('7.00') }])).toBeNull();
  });
});
