import { describe, expect, it } from 'vitest';

import {
  resolveOrderShipping,
  settingAt,
  shippingSourceAt,
  summariseShipping,
  type ShippingOrderInput,
  type ShippingSettingRow,
} from '../../../src/modules/costs/shipping-resolver.js';

const d = (iso: string) => new Date(`${iso}T12:00:00.000Z`);
const order = (over: Partial<ShippingOrderInput> = {}): ShippingOrderInput => ({
  orderId: 'o1',
  createdAt: d('2026-03-10'),
  currencyCode: 'EGP',
  charged: 60,
  regionKey: 'EG-C',
  regionName: 'Cairo',
  ...over,
});
const setting = (over: Partial<ShippingSettingRow> = {}): ShippingSettingRow => ({
  id: 's1',
  source: 'MERCHANT_RULE',
  defaultAmount: 50,
  currencyCode: 'EGP',
  effectiveFrom: d('2026-01-01'),
  effectiveUntil: null,
  rates: {},
  ...over,
});

describe('shipping cost resolver (AHM-180)', () => {
  describe('Shopify shipping charge', () => {
    it('treats what the customer paid as the cost, so profit/loss is zero', () => {
      const r = resolveOrderShipping(order(), [setting({ source: 'SHOPIFY_SHIPPING_CHARGE', defaultAmount: null, currencyCode: null })]);
      expect(r).toMatchObject({ source: 'SHOPIFY_SHIPPING_CHARGE', isDefault: false, charged: 60, cost: 60, profitLoss: 0, status: 'KNOWN' });
    });
    it('is the default for a store that has not chosen, and says it is not confirmed', () => {
      const r = resolveOrderShipping(order(), []);
      expect(r.source).toBe('SHOPIFY_SHIPPING_CHARGE');
      expect(r.isDefault).toBe(true);
      expect(r.sourceLabel).toContain('not confirmed');
    });
    it('is Unknown, not zero, when Shopify gave no shipping amount', () => {
      const r = resolveOrderShipping(order({ charged: null }), []);
      expect(r).toMatchObject({ cost: null, profitLoss: null, status: 'UNKNOWN', reason: 'NO_CHARGE_DATA' });
    });
  });

  describe('merchant rule', () => {
    it('flat rate: cost is the flat amount and profit/loss is charged minus cost', () => {
      const r = resolveOrderShipping(order({ charged: 70 }), [setting()]);
      expect(r).toMatchObject({ cost: 50, profitLoss: 20, usedDefaultRate: false, sourceLabel: 'Merchant rule: flat rate' });
    });
    it('a free-shipping order shows a shipping loss equal to the cost', () => {
      const r = resolveOrderShipping(order({ charged: 0 }), [setting()]);
      expect(r).toMatchObject({ charged: 0, cost: 50, profitLoss: -50 });
    });
    it('uses the region rate when the region has one', () => {
      const r = resolveOrderShipping(order(), [setting({ rates: { 'EG-C': 45, 'EG-GZ': 55 } })]);
      expect(r).toMatchObject({ cost: 45, usedDefaultRate: false, sourceLabel: 'Merchant rule: Cairo' });
    });
    it('falls back to the default when the region is unknown, and says so in the label', () => {
      const r = resolveOrderShipping(order({ regionKey: null, regionName: null }), [setting({ rates: { 'EG-C': 45 } })]);
      expect(r).toMatchObject({ cost: 50, usedDefaultRate: true });
      expect(r.sourceLabel).toBe('Merchant rule: default rate (region unknown)');
    });
    it('falls back to the default when a known region has no rate, naming the region', () => {
      const r = resolveOrderShipping(order({ regionKey: 'EG-ALX', regionName: 'Alexandria' }), [setting({ rates: { 'EG-C': 45 } })]);
      expect(r).toMatchObject({ cost: 50, usedDefaultRate: true });
      expect(r.sourceLabel).toContain('Alexandria');
    });
    it('does no currency conversion: a rule in another currency is Unknown', () => {
      const r = resolveOrderShipping(order({ currencyCode: 'USD' }), [setting()]);
      expect(r).toMatchObject({ cost: null, status: 'UNKNOWN', reason: 'CURRENCY_MISMATCH' });
    });
    it('keeps the cost when the charge is unknown, but not the profit/loss', () => {
      const r = resolveOrderShipping(order({ charged: null }), [setting()]);
      expect(r).toMatchObject({ cost: 50, profitLoss: null, status: 'KNOWN', reason: 'NO_CHARGE_DATA' });
    });
  });

  describe('courier', () => {
    it('is Unknown until courier fees exist: never zero and never the customer charge', () => {
      const r = resolveOrderShipping(order(), [setting({ source: 'COURIER', defaultAmount: null, currencyCode: null })]);
      expect(r).toMatchObject({ source: 'COURIER', cost: null, profitLoss: null, status: 'UNKNOWN', reason: 'NO_LINKED_SHIPMENT' });
    });
  });

  describe('switching the source', () => {
    const rows = [
      setting({ id: 'a', source: 'SHOPIFY_SHIPPING_CHARGE', defaultAmount: null, currencyCode: null, effectiveFrom: d('2026-01-01'), effectiveUntil: d('2026-03-01') }),
      setting({ id: 'b', source: 'MERCHANT_RULE', effectiveFrom: d('2026-03-01') }),
    ];
    it('orders before the switch keep their old source', () => {
      expect(resolveOrderShipping(order({ createdAt: d('2026-02-20') }), rows).source).toBe('SHOPIFY_SHIPPING_CHARGE');
      expect(resolveOrderShipping(order({ createdAt: d('2026-03-01') }), rows).source).toBe('MERCHANT_RULE');
    });
    it('an order before the first setting uses the unconfirmed default', () => {
      const r = resolveOrderShipping(order({ createdAt: d('2025-12-01') }), rows);
      expect(r.isDefault).toBe(true);
    });
    it('settingAt picks the latest active row', () => {
      expect(settingAt(rows, d('2026-03-15'))?.id).toBe('b');
      expect(settingAt(rows, d('2025-01-01'))).toBeNull();
    });
  });

  describe('summary', () => {
    it('counts Unknown orders and never adds them as zero', () => {
      const rows = [
        resolveOrderShipping(order({ orderId: 'a', charged: 0 }), [setting()]),
        resolveOrderShipping(order({ orderId: 'b', charged: 80 }), [setting()]),
        resolveOrderShipping(order({ orderId: 'c', charged: null, currencyCode: 'USD' }), [setting()]),
      ];
      const s = summariseShipping(rows);
      expect(s).toMatchObject({ orders: 3, knownOrders: 2, unknownOrders: 1, knownCost: 100, totalCost: null, lossOrders: 1, shippingLoss: -50, profitLoss: -20, charged: 80 });
    });
    it('gives a total cost only when every order is known', () => {
      const s = summariseShipping([resolveOrderShipping(order(), [setting()])]);
      expect(s.totalCost).toBe(50);
    });
  });
});

describe('the source with a courier connected (docs/COURIER_PROFIT.md)', () => {
  const since = d('2026-03-05');
  const rule = (from: string) => setting({ effectiveFrom: d(from) });
  it.each([
    ['no choice', [], '2026-03-10', 'COURIER'],
    ['a choice made before the courier', [rule('2026-01-01')], '2026-03-10', 'COURIER'],
    ['a choice made after the courier', [rule('2026-03-06')], '2026-03-10', 'MERCHANT_RULE'],
    ['an order from before the courier, no choice', [], '2026-03-04', 'SHOPIFY_SHIPPING_CHARGE'],
    ['an order from before the courier, with a choice', [rule('2026-01-01')], '2026-03-04', 'MERCHANT_RULE'],
  ] as const)('%s', (_name, settings, day, source) => {
    expect(shippingSourceAt([...settings], d(day), since).source).toBe(source);
  });
  it('a fee the courier has not reported is Unknown, never what the customer paid', () => {
    expect(resolveOrderShipping(order({ courierShipments: [] }), [], since)).toMatchObject({ source: 'COURIER', cost: null, status: 'UNKNOWN' });
  });
});
