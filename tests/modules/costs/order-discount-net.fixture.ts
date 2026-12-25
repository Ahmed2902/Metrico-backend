import { taxLine } from '../shopify/order/line-tax.cases.js';
import { allocation } from '../shopify/order/line-value.cases.js';

export interface Line {
  original: string; discounted: string; total: string; allocations: unknown; quantity: number; current: number; refunds: Array<[number, string | null]>;
  /** What Shopify says about tax. Left out: the order was read before Metrico stored it. `refunds` holds the tax of each refund. */
  tax?: { included: boolean | null; lines: unknown; orderNow: string | null; refunds?: Array<string | null>; left?: string; shipping?: string; shippingTax?: string };
}
/**
 * One product, four orders of one line. By hand, with the switch on:
 *   1. 2 x 100, 40 off the whole order, automatic. 200 - 40 = 160. One unit refunded for 80. Net 80.
 *   2. 1 x 100, 10 off the line and 9 as its share of a code. 100 - 10 - 9 = 81. Net 81.
 *   3. 100.00 for 3, 33.33 off by code. 66.67. All three refunded one by one at 22.22 = 66.66: a cent of rounding. Net 0.
 *   4. 1 x 100, 100 off. Net 0.
 *   Price 500, discounts 40 + 19 + 33.33 + 100 = 192.33, after discounts 307.67, refunds 80 + 66.67 = 146.67, net 161.
 *   500 - 192.33 - 146.67 = 161.
 */
export const LINES: Line[] = [
  { original: '200.00', discounted: '200.00', total: '0.00', allocations: [allocation('40.00')], quantity: 2, current: 1, refunds: [[1, '80.00']] },
  { original: '100.00', discounted: '81.00', total: '10.00', allocations: [allocation('10.00'), allocation('9.00')], quantity: 1, current: 1, refunds: [] },
  { original: '100.00', discounted: '100.00', total: '0.00', allocations: [allocation('33.33')], quantity: 3, current: 0, refunds: [[1, '22.22'], [1, '22.22'], [1, '22.22']] },
  { original: '100.00', discounted: '0.00', total: '100.00', allocations: [allocation('100.00')], quantity: 1, current: 1, refunds: [] },
];

/**
 * One product, five orders of one line, for a store that counts sales without tax (docs/SALES_WITHOUT_TAX.md). By hand, 14% VAT:
 *   1. 2 x 114, 22.80 off the order: 205.20 paid, 25.20 tax, 180 without. One unit back for 102.60 with 12.60 tax. Net 90. Shipping 57, 7 of it tax: 50.
 *   2. 1 x 114, 14 tax. Net 100.
 *   3. Tax on top: 1 x 100 with 14 added at checkout. Net 100. Shipping 10, 1.40 on top: 10.
 *   4. 1 x 57, 7 tax, all of it refunded. Net 0.
 *   5. 1 x 50, read before tax was stored: no tax, no refund, no unit removed. Net 50.
 *   As the customer saw it: 549 - 22.80 - 159.60 refunded. VAT still in the prices: 12.60 + 14 = 26.60. 549 - 22.80 - 159.60 - 26.60 = 340.
 *   Product screens: 180 + 100 + 100 + 50 + 50 = 480, refunds 90 + 50 = 140, net 340. 6 units.
 *   All tax the customers paid: 19.60 + 14 + 15.40 + 0 + 0 = 49. Shipping without tax: 60.
 */
export const TAXED_LINES: Line[] = [
  { original: '228.00', discounted: '228.00', total: '0.00', allocations: [allocation('22.80')], quantity: 2, current: 1, refunds: [[1, '102.60']],
    tax: { included: true, lines: [taxLine('25.20')], orderNow: '19.60', refunds: ['12.60'], left: '90.00', shipping: '57.00', shippingTax: '7.00' } },
  { original: '114.00', discounted: '114.00', total: '0.00', allocations: [], quantity: 1, current: 1, refunds: [], tax: { included: true, lines: [taxLine('14.00')], orderNow: '14.00', left: '100.00' } },
  { original: '100.00', discounted: '100.00', total: '0.00', allocations: [], quantity: 1, current: 1, refunds: [], tax: { included: false, lines: [taxLine('14.00')], orderNow: '15.40', shipping: '10.00', shippingTax: '1.40' } },
  { original: '57.00', discounted: '57.00', total: '0.00', allocations: [], quantity: 1, current: 0, refunds: [[1, '57.00']], tax: { included: true, lines: [taxLine('7.00')], orderNow: '0', refunds: ['7.00'], left: '0.00' } },
  { original: '50.00', discounted: '50.00', total: '0.00', allocations: [], quantity: 1, current: 1, refunds: [], tax: { included: null, lines: null, orderNow: '0' } },
];
/** An order with tax that Metrico never read: 114 paid, nobody knows how much of it is tax. */
export const UNREAD_TAX: Line = { original: '114.00', discounted: '114.00', total: '0.00', allocations: [], quantity: 1, current: 1, refunds: [], tax: { included: null, lines: null, orderNow: '14.00' } };
