import { describe, expect, it } from 'vitest';

import { lineSales, lineWorth, shippingWithoutTax } from '../../../../src/modules/shopify/order/line-value.js';
import { LINE_TAX_CASES, taxLine, taxRow } from './line-tax.cases.js';
import { LINE_CASES } from './line-value.cases.js';

const text = (value: { toString(): string } | null) => value?.toString() ?? null;

describe('a line without the tax in its price', () => {
  it.each(LINE_TAX_CASES)('$name', (c) => {
    const worth = lineWorth(taxRow(c), true);
    expect({ net: text(worth.net), refunded: text(worth.refunded), taxInPrice: text(worth.taxInPrice), reason: worth.reason }).toEqual({ net: c.net, refunded: c.refunded, taxInPrice: c.taxInPrice, reason: c.reason });
  });

  it('takes nothing out while the store counts sales with tax, whatever Shopify says about it', () => {
    for (const c of LINE_TAX_CASES.filter((x) => x.reason === null || x.name.includes('tax lines'))) {
      const worth = lineWorth(taxRow(c), false);
      expect(text(worth.net)).toBe(text(worth.paid));
      expect(text(worth.taxInPrice)).toBe('0');
    }
  });

  it('is the discount rule itself when tax comes on top', () => {
    for (const c of LINE_CASES) {
      const row = { ...c, refundLines: c.refunds.map((r) => ({ ...r, tax: null })), order: { currencyCode: 'EGP', taxesIncluded: false } };
      const worth = lineWorth(row, true);
      expect([text(worth.net), text(worth.refunded)]).toEqual([c.net, c.refunded]);
    }
  });

  it('gives the product screens the same units, and the amounts without tax', () => {
    const c = LINE_TAX_CASES.find((x) => x.name.startsWith('example 3'))!;
    expect(lineSales({ ...taxRow(c), discountNet: true, withoutTax: true })).toEqual({ units: 1, productRevenue: 180, refunds: 90 });
    // One removed unit takes its share of the value without tax: 180 / 2.
    const removed = LINE_TAX_CASES.find((x) => x.name.startsWith('one unit removed'))!;
    expect(lineSales({ ...taxRow(removed), discountNet: true, withoutTax: true })).toEqual({ units: 1, productRevenue: 180, refunds: 90 });
    const unread = LINE_TAX_CASES.find((x) => x.name.startsWith('example 8'))!;
    expect(lineSales({ ...taxRow(unread), discountNet: true, withoutTax: true })).toEqual({ units: 0, productRevenue: null, refunds: null, reason: 'TAX_NOT_READ' });
  });

  it('adds up to the cent on 3,000 random lines: price - discount - refunds - tax = net', () => {
    // A small seeded generator, so a failure can be repeated.
    let seed = 20270106;
    const next = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % max;
    };
    const money = (minor: number) => (minor / 100).toFixed(2);
    for (let i = 0; i < 3_000; i += 1) {
      const quantity = 1 + next(5);
      const price = quantity * (100 + next(50_000));
      const discount = next(Math.floor(price / 2));
      const paid = price - discount;
      const tax = Math.round((paid * 14) / 114);
      const back = next(quantity + 1);
      const refunds = Array.from({ length: back }, () => ({ quantity: 1, subtotal: Math.floor(paid / quantity), tax: Math.floor(tax / quantity) }));
      const row = {
        originalTotal: money(price), discountedTotal: money(price), totalDiscount: '0', discountAllocations: discount > 0 ? [{ allocatedAmountSet: { shopMoney: { amount: money(discount), currencyCode: 'EGP' } } }] : [],
        taxLines: [taxLine(money(tax))], quantity, currentQuantity: quantity - back, refundLines: refunds.map((r) => ({ quantity: 1, subtotal: money(r.subtotal), tax: money(r.tax) })),
        order: { currencyCode: 'EGP', taxesIncluded: true },
      };
      const worth = lineWorth(row, true);
      expect(worth.reason, `line ${i}`).toBeNull();
      const net = worth.net!.minus(worth.refunded!);
      const refundPaid = worth.paid!.minus(worth.taxInPrice!).minus(net);
      const expectedRefund = refunds.reduce((sum, r) => sum + r.subtotal, 0);
      // Everything back within a cent a row is everything: then the refund is the whole line.
      const all = back === quantity && worth.refunded!.equals(worth.net!);
      expect(Math.round(refundPaid.toNumber() * 100), `line ${i}`).toBe(all ? paid : expectedRefund);
      expect(Math.round(net.toNumber() * 100), `line ${i}`).toBe(all ? 0 : price - discount - expectedRefund - (tax - refunds.reduce((sum, r) => sum + r.tax, 0)));
    }
  });
});

describe('shipping without its tax', () => {
  const order = { taxesIncluded: true as boolean | null, currentShippingAmount: '57.00', currentShippingTaxAmount: '7.00' as string | null, currentTotalTaxAmount: '35.00' as string | null, _count: { refunds: 0 } };
  it.each([
    ['example 6: tax in the price', {}, '50'],
    ['tax on top', { taxesIncluded: false }, '57'],
    ['tax not read', { currentShippingTaxAmount: null }, null],
    ['more tax than shipping', { currentShippingTaxAmount: '57.01' }, null],
    ['an old order with tax', { taxesIncluded: null }, null],
    ['an old order without tax', { taxesIncluded: null, currentTotalTaxAmount: '0' }, '57'],
    ['an old order without tax now, after a refund', { taxesIncluded: null, currentTotalTaxAmount: '0', _count: { refunds: 1 } }, null],
    ['free shipping on an order with unread tax', { taxesIncluded: null, currentShippingAmount: '0' }, '0'],
    ['no shipping amount', { currentShippingAmount: null }, null],
  ])('%s', (_name, over, expected) => {
    expect(text(shippingWithoutTax({ ...order, ...over }))).toBe(expected);
  });
});
