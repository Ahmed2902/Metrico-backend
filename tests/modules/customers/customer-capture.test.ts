import { describe, expect, it } from 'vitest';

import { orderValues } from '../../../src/modules/business-performance/money-inputs.js';
import { knownValue, measure, unknownValue, type Measure, type OrderMoney } from '../../../src/modules/business-performance/money-statement.js';
import { ORDER_HISTORY_BULK_QUERY } from '../../../src/modules/shopify/order/shopify-order.queries.js';
import { withOrderCustomerFields, withoutOrderCustomerFields } from '../../../src/modules/shopify/order/shopify-order.customer-fields.js';
import { shopifyOrderHeaderSchema } from '../../../src/modules/shopify/order/shopify-order.schema.js';
import { customerProofHash } from '../../../src/modules/tracking-core/index.js';

describe('customerProofHash', () => {
  it('is a stable, store-scoped digest that does not contain the id', () => {
    const a = customerProofHash('store-1', 'gid://shopify/Customer/1');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(customerProofHash('store-1', 'gid://shopify/Customer/1'));
    expect(a).not.toContain('Customer');
    // The same Shopify customer in another store is a different key: customers cannot be joined across stores.
    expect(a).not.toBe(customerProofHash('store-2', 'gid://shopify/Customer/1'));
    expect(a).not.toBe(customerProofHash('store-1', 'gid://shopify/Customer/2'));
  });
});

describe('the customer field in order queries', () => {
  it('is added once, and only the id is asked for', () => {
    const q = withOrderCustomerFields(ORDER_HISTORY_BULK_QUERY);
    expect(q).toMatch(/customer\s*\{\s*id\s*\}/);
    expect(withOrderCustomerFields(q)).toBe(q);
    expect(q.match(/customer\s*\{/g)?.length).toBe(1);
    expect(q).not.toMatch(/customer\s*\{[^}]*(email|phone|firstName|lastName|displayName)/);
  });

  it('is left out of the standard query, so the default sync never asks for it', () => {
    expect(ORDER_HISTORY_BULK_QUERY).not.toMatch(/customer\s*\{/);
  });

  it('is removed again for a shop where Shopify denies the customer field', () => {
    const q = withOrderCustomerFields(ORDER_HISTORY_BULK_QUERY);
    expect(withoutOrderCustomerFields(q).replace(/\s+/g, ' ')).toBe(ORDER_HISTORY_BULK_QUERY.replace(/\s+/g, ' '));
  });
});

describe('the order header schema', () => {
  const bag = (amount: string) => ({ shopMoney: { amount, currencyCode: 'EGP' }, presentmentMoney: { amount, currencyCode: 'EGP' } });
  const base = {
    id: 'gid://shopify/Order/1', name: '#1', createdAt: '2026-03-01T10:00:00.000Z', test: false, currencyCode: 'EGP',
    currentSubtotalPriceSet: bag('1'), currentShippingPriceSet: bag('1'), currentTotalDiscountsSet: bag('0'), currentTotalTaxSet: bag('0'), currentTotalPriceSet: bag('1'),
  };
  const parse = (extra: object) => shopifyOrderHeaderSchema.safeParse({ ...base, ...extra });

  it('keeps only the customer id and drops any personal field Shopify might send', () => {
    const res = parse({ customer: { id: 'gid://shopify/Customer/9', email: 'a@b.com', phone: '+201000000000', firstName: 'A' } });
    if (!res.success) return expect(res.error.issues).toEqual([]);
    expect(res.data.customer).toEqual({ id: 'gid://shopify/Customer/9' });
  });

  it('accepts a guest order (null) and an order synced without the field (undefined)', () => {
    const guest = parse({ customer: null });
    const absent = parse({});
    if (!guest.success || !absent.success) return expect([guest.success, absent.success]).toEqual([true, true]);
    expect(guest.data.customer).toBeNull();
    expect(absent.data.customer).toBeUndefined();
  });
});

const known = (n: number): Measure => knownValue(n);
function order(over: Partial<OrderMoney> = {}): OrderMoney {
  return {
    date: '2026-03-01',
    grossSales: known(200),
    discounts: known(20),
    refunds: known(30),
    shippingCharged: known(40),
    shippingCost: known(25),
    shippingSource: 'CHARGED',
    cogsUnit: known(60),
    cogsCustom: measure(),
    paymentFeesActual: measure(),
    paymentFeesEstimated: known(5),
    otherCosts: { PACKAGING: 3 },
    otherCostsUnknown: 0,
    otherCostsTotal: 1,
    ...over,
  } as OrderMoney;
}

describe('orderValues', () => {
  it('adds up net revenue and contribution when every input is known', () => {
    // net 200 - 20 - 30 = 150; contribution 150 + 40 - 60 - 25 - 5 - 3 = 97
    expect(orderValues(order())).toEqual({ netRevenue: 150, contribution: 97 });
  });

  it('gives a revenue but no contribution when a product cost is missing, never a flattering number', () => {
    expect(orderValues(order({ cogsUnit: unknownValue() }))).toEqual({ netRevenue: 150, contribution: null });
  });

  it('gives neither when the revenue itself is incomplete', () => {
    expect(orderValues(order({ refunds: unknownValue() }))).toEqual({ netRevenue: null, contribution: null });
  });

  it('treats an unknown other cost as unknown, and counts known ones as money, not as a count', () => {
    expect(orderValues(order({ otherCostsUnknown: 1 })).contribution).toBeNull();
    expect(orderValues(order({ otherCosts: { PACKAGING: 3, GIFT: 2 }, otherCostsTotal: 2 })).contribution).toBe(95);
  });
});
