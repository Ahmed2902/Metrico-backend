import { describe, expect, it } from 'vitest';

import { lineNetTotal, lineRefund, lineSales } from '../../../../src/modules/shopify/order/line-value.js';
import { allocation, LINE_CASES, type LineCase } from './line-value.cases.js';

const row = (c: LineCase, discountNet: boolean) => ({ ...c, discountNet, order: { currencyCode: 'EGP' }, refundLines: c.refunds });

describe('line value after all discounts', () => {
  it.each(LINE_CASES)('$name', (c) => {
    const net = lineNetTotal(c, 'EGP');
    expect(net?.toString() ?? null).toBe(c.net);
    expect(lineRefund({ net, quantity: c.quantity, refunds: c.refunds })?.toString() ?? null).toBe(c.refunded);
  });

  it('gives the lines of an order the order subtotal, cents included', () => {
    // 100.00 off over three equal lines of 100.00: Shopify gives 33.34, 33.33 and 33.33.
    // 66.66 + 66.67 + 66.67 = 200.00 = 300.00 - 100.00.
    const nets = ['33.34', '33.33', '33.33'].map((amount) =>
      lineNetTotal({ originalTotal: '100.00', discountedTotal: '100.00', totalDiscount: '0', discountAllocations: [allocation(amount)] }, 'EGP')!,
    );
    expect(nets.map(String)).toEqual(['66.66', '66.67', '66.67']);
    expect(nets.reduce((sum, net) => sum.plus(net)).toString()).toBe('200');
  });

  it('leaves no part of a cent behind when a float would', () => {
    // 0.30 - 0.10 - 0.20 = 0 exactly (in floats it is not).
    expect(lineNetTotal({ originalTotal: '0.30', discountedTotal: '0.30', totalDiscount: '0', discountAllocations: [allocation('0.10'), allocation('0.20')] }, 'EGP')!.toString()).toBe('0');
  });
});

describe('one line as the product screens read it', () => {
  it.each(LINE_CASES)('switch on: $name', (c) => {
    const sales = lineSales(row(c, true));
    if (c.net === null || c.refunded === null) return expect(sales).toMatchObject({ productRevenue: null, refunds: null });
    expect(sales).toMatchObject({ productRevenue: Number(c.net), refunds: Number(c.refunded) });
  });

  it('switch off: keeps the earlier numbers, the cap and the zeroes included', () => {
    const found = (name: string) => LINE_CASES.find((c) => c.name === name)!;
    // Shopify's line total, whatever the allocations say.
    expect(lineSales(row(found('whole-order automatic discount'), false))).toEqual({ units: 0, productRevenue: 200, refunds: 0 });
    // 200 x 1 of 2 units = 100, above the 80 refunded.
    expect(lineSales(row(found('partial refund'), false))).toEqual({ units: 1, productRevenue: 200, refunds: 100 });
    expect(lineSales({ ...row(found('missing price'), false), discountedTotal: null })).toEqual({ units: 0, productRevenue: 0, refunds: 0 });
    // Refunded 300 on a line of 200: capped at 200.
    expect(lineSales({ ...row(found('no discount'), false), refundLines: [{ quantity: 2, subtotal: '300' }] })).toEqual({ units: 2, productRevenue: 200, refunds: 200 });
  });

  it('switch on: units removed without a refund still leave the product screens', () => {
    // Worth 160 for 2 units, one removed before payment and no refund row: 160 x 1/2 = 80 off.
    const c = { ...LINE_CASES.find((x) => x.name === 'whole-order automatic discount')!, currentQuantity: 1 };
    expect(lineSales(row(c, true))).toEqual({ units: 1, productRevenue: 160, refunds: 80 });
  });
});
