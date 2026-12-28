import { describe, expect, it } from 'vitest';

import type { Bill } from '../../../src/modules/costs/index.js';
import { vatByRate, vatDifference, vatPaidItems, vatPaidTotal, type VatOrder, type VatOrderLine } from '../../../src/modules/business-performance/vat.js';
import { vatOfBill } from '../../../src/modules/costs/index.js';

const tax = (amount: string, ratePercentage: number | undefined = 14, title = 'VAT') => ({ title, ...(ratePercentage === undefined ? {} : { ratePercentage }), priceSet: { shopMoney: { amount, currencyCode: 'EGP' } } });
const line = (price: number, taxLines: unknown, over: Partial<VatOrderLine> = {}): VatOrderLine => ({
  quantity: 1, currentQuantity: 1, originalTotal: price, discountedTotal: price, totalDiscount: 0, discountAllocations: [], taxLines, priceAfterDiscountsBeforeTax: null, refundLines: [], ...over,
});
const order = (lines: VatOrderLine[], currentTotalTaxAmount: number | null, over: Partial<VatOrder> = {}): VatOrder => ({
  currencyCode: 'EGP', taxesIncluded: true, currentTotalAmount: lines.reduce((sum, l) => sum + Number(l.originalTotal), 0), currentTotalTaxAmount, currentShippingAmount: 0, currentShippingTaxAmount: null, refunds: 0, lines, ...over,
});
/** Every row of the table together is Shopify's tax. */
const sum = (view: ReturnType<typeof vatByRate>) => view.rates.reduce((s, r) => s + r.vat, 0) + (view.shipping?.vat ?? 0) + (view.notSplit?.vat ?? 0);

describe('VAT collected per rate', () => {
  it('splits an order over its rates, its shipping and what has no VAT', () => {
    const view = vatByRate([order([line(114, [tax('14.00')]), line(105, [tax('5.00', 5, 'Reduced VAT')]), line(50, [])], 26, { currentTotalAmount: 326, currentShippingAmount: 57, currentShippingTaxAmount: 7 })], 2);
    expect(view).toEqual({
      rates: [{ title: 'VAT', rate: 14, sales: 100, vat: 14 }, { title: 'Reduced VAT', rate: 5, sales: 100, vat: 5 }],
      shipping: { sales: 50, vat: 7 }, withoutVat: { sales: 50 }, notSplit: null,
    });
    expect(sum(view)).toBe(26);
  });

  it('counts prices with the tax on top the same way, and adds orders of one rate together', () => {
    const onTop = order([line(100, [tax('14.00')])], 14, { taxesIncluded: false, currentTotalAmount: 114 });
    expect(vatByRate([onTop, order([line(114, [tax('14.00', 14, 'vat')])], 14)], 2).rates).toEqual([{ title: 'VAT', rate: 14, sales: 200, vat: 28 }]);
  });

  it('takes a refund off the rate it had', () => {
    const refunded = line(228, [tax('28.00')], { quantity: 2, currentQuantity: 1, refundLines: [{ quantity: 1, subtotal: 114, tax: 14 }] });
    expect(vatByRate([order([refunded], 14, { currentTotalAmount: 114, refunds: 1 })], 2)).toMatchObject({ rates: [{ rate: 14, sales: 100, vat: 14 }], notSplit: null });
    // All of it went back: nothing is taxed any more, and nothing is sold.
    const all = line(114, [tax('14.00')], { currentQuantity: 0, refundLines: [{ quantity: 1, subtotal: 114, tax: 14 }] });
    expect(vatByRate([order([all], 0, { currentTotalAmount: 0, refunds: 1 })], 2)).toEqual({ rates: [], shipping: null, withoutVat: { sales: 0 }, notSplit: null });
  });

  it('two taxes on one line give the refund back in proportion', () => {
    const two = line(120, [tax('10.00', 10, 'State'), tax('10.00', 10, 'City')], { quantity: 2, currentQuantity: 1, refundLines: [{ quantity: 1, subtotal: 60, tax: 10 }] });
    expect(vatByRate([order([two], 10, { currentTotalAmount: 60, refunds: 1 })], 2).rates).toMatchObject([{ vat: 5, sales: 50 }, { vat: 5, sales: 50 }]);
  });

  it('shows what it cannot split as one amount, never as a guess', () => {
    const cases = [
      order([line(114, [tax('14.00', undefined)])].map((l) => ({ ...l, taxLines: [{ priceSet: tax('14.00').priceSet }] })), 14), // read before the rate was stored
      order([line(114, null)], 14),
      order([line(114, [tax('14.00')])], 9), // does not add up to Shopify's total
      order([line(114, [tax('14.00')])], 21, { currentTotalAmount: 171, currentShippingAmount: 57 }), // the tax of shipping is not read
      order([line(114, [tax('14.00')])], 14, { taxesIncluded: null }),
    ];
    for (const one of cases) {
      const view = vatByRate([one], 2);
      expect(view).toMatchObject({ rates: [], shipping: null, notSplit: { orders: 1, sales: Number(one.currentTotalAmount) - Number(one.currentTotalTaxAmount), vat: Number(one.currentTotalTaxAmount) } });
    }
    expect(vatByRate([order([line(114, null)], 14, { currentTotalAmount: null })], 2).notSplit).toEqual({ orders: 1, sales: null, vat: 14 });
  });

  it('puts a cent of rounding on the largest part, and leaves an order without a read tax out', () => {
    const view = vatByRate([order([line(114, [tax('14.00')]), line(10.5, [tax('0.50', 5)])], 14.51), order([line(114, null)], null)], 2);
    expect(view.rates.map((r) => r.vat)).toEqual([14.01, 0.5]);
    expect(view.notSplit).toBeNull();
  });
});

const bill = (over: Partial<Bill> = {}): Bill => ({ source: 'EXPENSE', id: 'rent', name: 'Rent', group: 'Rent', usuallyNoVat: false, date: '2026-03-01', amount: 1140, vatPercent: 14, vatOnTop: false, ...over });
const paid = (input: Partial<Parameters<typeof vatPaidItems>[0]>) => vatPaidItems({ bills: [], purchases: [], invoices: [], ...input }, 100);

describe('VAT paid', () => {
  it('is the VAT inside the amount, or on top of one entered without it', () => {
    expect([vatOfBill(114, 14, false, 100), vatOfBill(100, 14, false, 100), vatOfBill(100, 0, false, 100), vatOfBill(114, 14, false, 1), vatOfBill(100, 14, true, 100)]).toEqual([14, 12.28, 0, 14, 14]);
  });

  it('adds the bills of one expense, purchases and invoices', () => {
    const items = paid({
      bills: [bill({ amount: 114, date: '2026-03-08' }), bill({ amount: 114 }), bill({ id: 'pay', name: 'Pay', vatPercent: 0 })],
      purchases: [{ id: 'p', name: 'Nile', date: '2026-03-04', amount: 500, vat: 61.4, said: true }],
      invoices: [{ id: 'i', name: 'Ads', date: '2026-03-05', vat: 10 }],
    });
    expect(items[0]).toMatchObject({ id: 'rent', bills: 2, amount: 228, vat: 28, date: '2026-03-08' });
    expect(vatPaidTotal(items, 100)).toEqual({ amount: 99.4, knownAmount: 99.4, missing: [], notSaid: 0 });
  });

  it('is Unknown with "at least" while something does not say its VAT', () => {
    const items = paid({ bills: [bill(), bill({ id: 'b', vatPercent: null }), bill({ id: 'old', source: 'OLD_MONTHLY_COST', vatPercent: null })], purchases: [{ id: 'p', name: null, date: '2026-03-04', amount: 500, vat: null, said: false }] });
    expect(vatPaidTotal(items, 100)).toEqual({ amount: null, knownAmount: 140, missing: ['NOT_SAID'], notSaid: 3 });
    expect(items.map((i) => i.canSay)).toEqual([true, true, false, true]);
  });

  it('needs an exchange rate only where there is VAT', () => {
    expect(vatPaidTotal(paid({ bills: [bill({ amount: null, vatPercent: 0 })] }), 100).amount).toBe(0);
    expect(vatPaidTotal(paid({ bills: [bill({ amount: null })], purchases: [{ id: 'p', name: null, date: '2026-03-04', amount: null, vat: null, said: true }] }), 100)).toMatchObject({ amount: null, missing: ['NO_EXCHANGE_RATE'], notSaid: 0 });
  });

  it('says nothing was recorded instead of 0', () => {
    expect(vatPaidTotal([], 100)).toEqual({ amount: null, knownAmount: 0, missing: ['NOTHING_RECORDED'], notSaid: 0 });
  });

  it('has a difference only when both sides are known', () => {
    expect(vatDifference({ amount: 100.1 }, { amount: 0.2 }, 100)).toBe(99.9);
    expect(vatDifference({ amount: 10 }, { amount: 30 }, 100)).toBe(-20);
    expect(vatDifference({ amount: null }, { amount: 30 }, 100)).toBeNull();
    expect(vatDifference({ amount: 10 }, { amount: null }, 100)).toBeNull();
  });
});
