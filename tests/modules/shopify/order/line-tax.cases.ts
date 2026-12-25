/**
 * Hand-worked cases for an order line without the tax in its price (docs/SALES_WITHOUT_TAX.md), 14% VAT. The TypeScript rule and
 * the SQL fragment both run through this one table. The arithmetic is in the comments; nothing here is computed.
 */
import { allocation } from './line-value.cases.js';

export const taxLine = (amount: unknown, currencyCode: unknown = 'EGP') => ({ priceSet: { shopMoney: { amount, currencyCode } }, channelLiable: false });

export interface LineTaxCase {
  name: string;
  /** The order's shop currency; EGP when not said. */
  currencyCode?: string;
  taxesIncluded: boolean | null;
  /** Shopify's tax of the order as it is now. */
  currentTotalTaxAmount: string | null;
  originalTotal: string;
  discountAllocations: unknown;
  taxLines: unknown;
  quantity: number;
  currentQuantity: number;
  refunds: Array<{ quantity: number; subtotal: string | null; tax: string | null }>;
  /** A refund on the order that is not of this line. */
  otherRefund: boolean;
  /** `priceAfterDiscountsBeforeTax`: Shopify's value of the units that are left. */
  shopifyLeft: string | null;
  net: string | null;
  refunded: string | null;
  taxInPrice: string | null;
  reason: 'TAX_NOT_READ' | 'UNREADABLE_LINES' | null;
}

/** Two units at 114.00 with 10% off the whole order: 228.00 - 22.80 = 205.20 paid, 25.20 of it tax, 180.00 without. */
const line = (c: Partial<LineTaxCase> & Pick<LineTaxCase, 'name'>): LineTaxCase => ({
  taxesIncluded: true, currentTotalTaxAmount: '25.20', originalTotal: '228.00', discountAllocations: [allocation('22.80')], taxLines: [taxLine('25.20')],
  quantity: 2, currentQuantity: 2, refunds: [], otherRefund: false, shopifyLeft: null, net: '180', refunded: '0', taxInPrice: '25.2', reason: null, ...c,
});
const yen = (c: Partial<LineTaxCase> & Pick<LineTaxCase, 'name'>): LineTaxCase =>
  line({ currencyCode: 'JPY', originalTotal: '1101', discountAllocations: [], taxLines: [taxLine('100', 'JPY')], currentTotalTaxAmount: '100', quantity: 3, currentQuantity: 2, net: '1001', ...c });
const notRead = { net: null, refunded: null, taxInPrice: null, reason: 'TAX_NOT_READ' as const };
const oneBack = [{ quantity: 1, subtotal: '102.60', tax: '12.60' }];

export const LINE_TAX_CASES: LineTaxCase[] = [
  // The contract's worked examples 1, 2, 3, 4, 5, 7 and 8.
  line({ name: 'example 1: two units', discountAllocations: [], taxLines: [taxLine('28.00')], shopifyLeft: '200.00', net: '200', taxInPrice: '28' }),
  line({ name: 'example 2: 10% off the whole order', shopifyLeft: '180.00' }),
  // 102.60 - 12.60 = 90 went back; 25.20 - 12.60 = 12.60 of tax is left.
  line({ name: 'example 3: one unit refunded', currentQuantity: 1, refunds: oneBack, shopifyLeft: '90.00', refunded: '90', taxInPrice: '12.6' }),
  line({ name: 'example 4: both units refunded', currentQuantity: 0, refunds: [{ quantity: 2, subtotal: '205.20', tax: '25.20' }], shopifyLeft: '0.00', refunded: '180', taxInPrice: '0' }),
  line({ name: 'example 5: tax on top', taxesIncluded: false, originalTotal: '200.00', discountAllocations: [], taxLines: [taxLine('28.00')], shopifyLeft: '200.00', net: '200', taxInPrice: '0' }),
  line({ name: 'example 7: one unit at 99.99', originalTotal: '99.99', discountAllocations: [], taxLines: [taxLine('12.28')], quantity: 1, currentQuantity: 1, shopifyLeft: '87.71', net: '87.71', taxInPrice: '12.28' }),
  line({ name: 'example 8: the tax field was never read', taxesIncluded: null, taxLines: null, ...notRead }),

  // Tax on top: the refund's own tax is not inside its amount either. 200 - 100 = 100.
  line({ name: 'tax on top, one unit refunded', taxesIncluded: false, originalTotal: '200.00', discountAllocations: [], taxLines: [taxLine('28.00')], currentQuantity: 1,
    refunds: [{ quantity: 1, subtotal: '100.00', tax: '14.00' }], shopifyLeft: '100.00', net: '200', refunded: '100', taxInPrice: '0' }),
  line({ name: 'tax on top does not need the tax lines', taxesIncluded: false, taxLines: null, net: '205.2', taxInPrice: '0' }),
  line({ name: 'prices with tax, but nothing taxed on this line', taxLines: [], shopifyLeft: '205.20', net: '205.2', taxInPrice: '0' }),
  // Two taxes on one line: 20.00 + 5.20.
  line({ name: 'two tax lines', taxLines: [taxLine('20.00'), taxLine('5.20')] }),

  // An order from before the field was stored. Without tax, refund or removed unit there is nothing to take out.
  line({ name: 'old order without any tax', taxesIncluded: null, currentTotalTaxAmount: '0', taxLines: null, net: '205.2', taxInPrice: '0' }),
  line({ name: 'old order, tax 0 now but something was refunded', taxesIncluded: null, currentTotalTaxAmount: '0', taxLines: null, otherRefund: true, ...notRead }),
  line({ name: 'old order, tax 0 now but a unit was removed', taxesIncluded: null, currentTotalTaxAmount: '0', taxLines: null, currentQuantity: 1, ...notRead }),
  line({ name: 'old order without a stored tax total', taxesIncluded: null, currentTotalTaxAmount: null, taxLines: null, ...notRead }),

  // A tax that cannot be read.
  line({ name: 'tax lines missing', taxLines: null, ...notRead }),
  line({ name: 'tax lines not a list', taxLines: {}, ...notRead }),
  line({ name: 'tax as a JSON number', taxLines: [taxLine(25.2)], ...notRead }),
  line({ name: 'negative tax', taxLines: [taxLine('-25.20')], ...notRead }),
  line({ name: 'tax with an exponent', taxLines: [taxLine('2.52e1')], ...notRead }),
  line({ name: 'tax in another currency', taxLines: [taxLine('25.20', 'USD')], ...notRead }),
  line({ name: 'one of two tax lines without an amount', taxLines: [taxLine('20.00'), {}], ...notRead }),
  line({ name: 'a tax line that is null', taxLines: [null], ...notRead }),
  line({ name: 'more tax than price', taxLines: [taxLine('205.21')], ...notRead }),
  line({ name: 'refund without its tax', currentQuantity: 1, refunds: [{ quantity: 1, subtotal: '102.60', tax: null }], ...notRead, net: '180' }),
  line({ name: 'refund with more tax than value', currentQuantity: 1, refunds: [{ quantity: 1, subtotal: '10.00', tax: '12.60' }], ...notRead, net: '180' }),
  // The discount rule's own reasons stay what they were.
  line({ name: 'refund without a value', currentQuantity: 1, refunds: [{ quantity: 1, subtotal: null, tax: '0.00' }], refunded: null, taxInPrice: null, reason: 'UNREADABLE_LINES' }),
  line({ name: 'discounts missing', discountAllocations: null, net: null, refunded: null, taxInPrice: null, reason: 'UNREADABLE_LINES' }),

  line({ name: 'discounts missing and the tax not read either', discountAllocations: null, taxLines: null, ...notRead }),

  // Shopify's own figures against ours.
  // The refund says 90.00, which is the unit without tax, and still reports 12.60: the assumption is wrong, so nothing is guessed.
  line({ name: 'the refund does not hold its tax', currentQuantity: 1, refunds: [{ quantity: 1, subtotal: '90.00', tax: '12.60' }], ...notRead }),
  line({ name: 'more tax refunded than the line had', currentQuantity: 1, refunds: [{ quantity: 1, subtotal: '150.00', tax: '25.23' }], ...notRead }),
  line({ name: 'Shopify says another value', shopifyLeft: '180.02', ...notRead }),
  line({ name: 'Shopify is a cent away', shopifyLeft: '180.01' }),
  // One refund row: two cents are allowed, three are not.
  line({ name: 'two cents away after one refund', currentQuantity: 1, refunds: oneBack, shopifyLeft: '90.02', refunded: '90', taxInPrice: '12.6' }),
  line({ name: 'three cents away after one refund', currentQuantity: 1, refunds: oneBack, shopifyLeft: '90.03', ...notRead }),
  // Shopify counts both units although one was refunded: not the same units, so there is nothing to compare.
  line({ name: 'Shopify counts other units', refunds: oneBack, shopifyLeft: '180.00', refunded: '90', taxInPrice: '12.6' }),
  // 50.00 for a unit of 102.60 sits nearer 90.00, the share without tax, than 102.60: nothing is guessed. Shopify works out a
  // refund line's value itself; an amount typed by hand goes to the money transaction, not to the line.
  line({ name: 'a refund line worth less than its share without tax', currentQuantity: 1, refunds: [{ quantity: 1, subtotal: '50.00', tax: '6.14' }], shopifyLeft: '90.00', ...notRead }),
  // Halfway between 90.00 and 102.60 is 96.30: from there down the refund does not hold its tax.
  line({ name: 'just above halfway', currentQuantity: 1, refunds: [{ quantity: 1, subtotal: '96.31', tax: '11.83' }], refunded: '84.48', taxInPrice: '13.37' }),
  line({ name: 'halfway', currentQuantity: 1, refunds: [{ quantity: 1, subtotal: '96.30', tax: '11.83' }], ...notRead }),

  // Whole yen: 3 for 1101, 100 of it tax. One back is 367 with its tax, 334 without: further apart than any rounding tolerance.
  yen({ name: 'yen, a refund that holds its tax', refunds: [{ quantity: 1, subtotal: '367', tax: '33' }], refunded: '334', taxInPrice: '67' }),
  yen({ name: 'yen, a refund that does not', refunds: [{ quantity: 1, subtotal: '334', tax: '33' }], ...notRead }),
  // 1 yen of tax per unit is within 2 yen: the two shares cannot be told apart and the line stays known, right or wrong.
  yen({ name: 'yen, tax too small to test, holding it', originalTotal: '33', taxLines: [taxLine('3', 'JPY')], refunds: [{ quantity: 1, subtotal: '11', tax: '1' }], net: '30', refunded: '10', taxInPrice: '2' }),
  yen({ name: 'yen, tax too small to test, not holding it', originalTotal: '33', taxLines: [taxLine('3', 'JPY')], refunds: [{ quantity: 1, subtotal: '10', tax: '1' }], net: '30', refunded: '9', taxInPrice: '2' }),
  // The same in cents: 0.02 of tax per unit is not more than 0.02.
  line({ name: 'cents, tax too small to test, holding it', originalTotal: '0.42', discountAllocations: [], taxLines: [taxLine('0.06')], quantity: 3, currentQuantity: 2,
    refunds: [{ quantity: 1, subtotal: '0.14', tax: '0.02' }], net: '0.36', refunded: '0.12', taxInPrice: '0.04' }),
  line({ name: 'cents, tax too small to test, not holding it', originalTotal: '0.42', discountAllocations: [], taxLines: [taxLine('0.06')], quantity: 3, currentQuantity: 2,
    refunds: [{ quantity: 1, subtotal: '0.12', tax: '0.02' }], net: '0.36', refunded: '0.1', taxInPrice: '0.04' }),
  // 100 units at 10.00 with 0.50 off the order, all of it on the 50 that came back: 499.50, not half of 999.50.
  line({ name: 'a discount split unevenly over many units', originalTotal: '1000.00', discountAllocations: [allocation('0.50')], taxLines: [taxLine('122.75')], quantity: 100, currentQuantity: 50,
    refunds: [{ quantity: 50, subtotal: '499.50', tax: '61.34' }], net: '876.75', refunded: '438.16', taxInPrice: '61.41' }),
  line({ name: 'returned for nothing', currentQuantity: 0, refunds: [{ quantity: 2, subtotal: '0.00', tax: '0.00' }], shopifyLeft: '0.00' }),
  line({ name: 'one unit removed, nothing refunded', currentQuantity: 1, shopifyLeft: '90.00' }),
  // 114.00 for three, 14.00 tax. Back one by one: 3 x (38.00 - 4.67) = 99.99 of 100.00. The cent is rounding: all of it went back.
  line({ name: 'three refunds and a cent of rounding', originalTotal: '114.00', discountAllocations: [], taxLines: [taxLine('14.00')], quantity: 3, currentQuantity: 0,
    refunds: [1, 2, 3].map(() => ({ quantity: 1, subtotal: '38.00', tax: '4.67' })), shopifyLeft: '0.00', net: '100', refunded: '100', taxInPrice: '0' }),
];

/** A case as the TypeScript rule reads it. */
export const taxRow = (c: LineTaxCase) => ({
  originalTotal: c.originalTotal, discountedTotal: c.originalTotal, totalDiscount: '0', discountAllocations: c.discountAllocations, taxLines: c.taxLines, priceAfterDiscountsBeforeTax: c.shopifyLeft,
  quantity: c.quantity, currentQuantity: c.currentQuantity, refundLines: c.refunds,
  order: { currencyCode: c.currencyCode ?? 'EGP', taxesIncluded: c.taxesIncluded, currentTotalTaxAmount: c.currentTotalTaxAmount, _count: { refunds: c.refunds.length + (c.otherRefund ? 1 : 0) } },
});
