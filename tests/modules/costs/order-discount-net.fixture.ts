import { allocation } from '../shopify/order/line-value.cases.js';

export interface Line {
  original: string; discounted: string; total: string; allocations: unknown; quantity: number; current: number; refunds: Array<[number, string | null]>;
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
