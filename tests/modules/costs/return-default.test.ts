import { describe, expect, it } from 'vitest';

import { ReturnsService } from '../../../src/modules/costs/returns.service.js';

/** docs/RETURN_DEFAULT.md: the store's statement stands in for an inspection nobody made, and for nothing else. */
const at = new Date('2026-03-05T12:00:00Z');
const order = (id: string, returned: number) => ({
  id, name: id, shopifyCreatedAt: at, currencyCode: 'EGP', cancelledAt: null, displayFulfillmentStatus: 'FULFILLED', discountNet: false, withoutTax: false,
  refunds: [],
  lineItems: [{
    id: `${id}-line`, productId: 'p', variantId: 'v', title: 'Tee', sku: null, quantity: 2, currentQuantity: 2 - returned, originalTotal: 200, netTotal: 200,
    refundLines: returned ? [{ refund: { id: `${id}-r` }, quantity: returned, subtotal: 100, tax: null, restocked: false, restockType: null }] : [],
  }],
});
const rows = [order('unchecked', 1), order('lost', 1), order('costed', 1), order('fee-open', 1), order('kept', 0)];

function service(backInStockUnlessLost: boolean) {
  const repository = {
    storeInfo: async () => ({ currencyCode: 'EGP', ianaTimezone: 'UTC' }),
    ordersByIds: async () => rows,
    setting: async () => ({ backInStockUnlessLost, updatedAt: null }),
    unknownReturnFee: async () => new Set(['fee-open']),
    inspections: async () => new Map([['lost', { condition: 'LOST', note: null, updatedAt: at }]]),
    costs: async () => new Map([['costed', [{ id: 'c', component: 'HANDLING', amount: 5, currency: 'EGP', evidenced: true, confirmed: true, eventId: 'e' }]]]),
  };
  const costs = {
    resolveBatch: async (_s: string, _c: string, orders: typeof rows) =>
      orders.map((o) => ({ orderId: o.id, costs: { lines: o.lineItems.map((l) => ({ lineId: l.id, cogs: { unitCost: 60, source: 'SHOPIFY', versionId: 'c' }, items: [] })), orderItems: [] } })),
  };
  return new ReturnsService(repository as never, costs as never, () => at);
}

const read = async (on: boolean) =>
  new Map((await service(on).economicsForOrders('s', rows.map((r) => r.id))).map(({ view }) => [view.orderId, view]));

describe('returned items count as back in stock unless marked as lost', () => {
  it('off: an unchecked return is Unknown', async () => {
    const views = await read(false);
    expect(views.get('unchecked')!.returnLoss!.returnLoss).toMatchObject({ status: 'UNKNOWN', total: null });
    expect([...views.values()].some((v) => v.bySetting)).toBe(false);
  });

  it('on: the unchecked return has a known 0, says why, and product cost does not move', async () => {
    const off = await read(false);
    const on = await read(true);
    expect(on.get('unchecked')).toMatchObject({ bySetting: true, inspection: null });
    expect(on.get('unchecked')!.returnLoss!.returnLoss).toMatchObject({ status: 'NONE_RECORDED', total: 0 });
    // Shopify has not restocked the unit, so its cost stays in COGS either way (REV-14).
    expect(on.get('unchecked')!.economics.totals.cogs).toEqual(off.get('unchecked')!.economics.totals.cogs);
    expect(on.get('unchecked')!.economics.totals.cogs.net).toBe(120);
  });

  it('on: an answer, a recorded cost and an open courier fee each win, and an order without a return is untouched', async () => {
    const off = await read(false);
    const on = await read(true);
    for (const id of ['lost', 'costed', 'fee-open', 'kept']) expect(on.get(id)).toEqual(off.get(id));
    expect(on.get('fee-open')!.returnLoss!.returnLoss.status).toBe('UNKNOWN');
  });
});
