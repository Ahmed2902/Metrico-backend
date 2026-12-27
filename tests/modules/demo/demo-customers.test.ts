import { describe, expect, it } from 'vitest';

import { DEMO_CITIES } from '../../../src/modules/demo/demo.courier.js';
import { addDemoShippingAndDiscounts, demoCustomers } from '../../../src/modules/demo/demo.everyday.js';
import { normaliseRegion } from '../../../src/modules/regions/region-normaliser.js';

describe('demo customers', () => {
  const orders = Array.from({ length: 700 }, (_, i) => ({ id: `order-${i}`, processedAt: new Date(Date.UTC(2026, 9, 1) + i * 3_600_000 * 2) }));
  const placed = demoCustomers(orders);

  it('counts each customer’s orders in the order they were placed, starting at 1', () => {
    const byKey = new Map<string, number[]>();
    for (const o of placed) byKey.set(o.customerKey, [...(byKey.get(o.customerKey) ?? []), o.customerOrderIndex]);
    for (const indexes of byKey.values()) expect(indexes).toEqual(indexes.map((_, i) => i + 1));
  });

  it('gives a believable share of returning customers in every month, with keys that are not personal data', () => {
    for (const month of [placed.slice(350), placed.slice(100, 350)]) {
      const returning = month.filter((o) => o.customerOrderIndex > 1).length / month.length;
      expect(returning).toBeGreaterThan(0.15);
      expect(returning).toBeLessThan(0.35);
    }
    expect(placed.every((o) => /^demo-customer-\d{4}$/.test(o.customerKey))).toBe(true);
  });
});

it('demo cities belong to the regions the real normaliser gives them', () => {
  for (const { city, regionKey } of DEMO_CITIES) expect(normaliseRegion({ countryCode: 'EG', city })).toMatchObject({ status: 'MATCHED', regionKey });
});

it('shipping and discounts change the order, its line, its payments and the cash to collect together', () => {
  const at = new Date();
  const ids = Array.from({ length: 200 }, (_, n) => `o${n}`);
  const orders = ids.map((id) => ({ id, storeId: 's', shopifyOrderId: id, shopifyCreatedAt: at, currencyCode: 'EGP', currentTotalAmount: 100, rawJson: {} }));
  const lines = ids.map((id) => ({ orderId: id, shopifyLineItemId: id, title: 'x', quantity: 1, originalTotal: 100, discountedTotal: 100, totalDiscount: 0, discountAllocations: [] as object[] }));
  const gateways = ids.flatMap((id, n) => (n === 0 ? [50, 50] : [100]).map((amount) => ({ storeId: 's', orderId: id, gatewayKey: 'card', gatewayName: 'Card', amount })));
  const courierOrders = ids.map((orderId, sequence) => ({ orderId, name: orderId, processedAt: at, price: 100, productIndex: 0, cod: true, sequence }));
  addDemoShippingAndDiscounts({ orders, lines, gateways, courierOrders, shippingCharge: 6 });
  const read = orders as unknown as Array<Record<string, number>>;
  for (const [n, order] of read.entries()) {
    const total = 100 - order.currentTotalDiscountsAmount! + order.currentShippingAmount!;
    expect(order.currentTotalAmount).toBeCloseTo(total, 2);
    expect(courierOrders[n]!.price).toBeCloseTo(total, 2);
    expect(gateways.filter((g) => g.orderId === ids[n]).reduce((sum, g) => sum + g.amount, 0)).toBeCloseTo(total, 2);
    expect(lines[n]!.totalDiscount).toBe(order.currentTotalDiscountsAmount);
    expect(lines[n]!.discountedTotal).toBe(100 - lines[n]!.totalDiscount);
    expect(lines[n]!.discountAllocations.length).toBe(order.currentTotalDiscountsAmount! > 0 ? 1 : 0);
  }
  const share = (pick: (o: Record<string, number>) => boolean) => read.filter(pick).length / read.length;
  expect(share((o) => o.currentShippingAmount! > 0)).toBeGreaterThan(0.7);
  expect(share((o) => o.currentTotalDiscountsAmount! > 0)).toBeGreaterThan(0.1);
  expect(share((o) => o.currentTotalDiscountsAmount! > 0)).toBeLessThan(0.25);
});
