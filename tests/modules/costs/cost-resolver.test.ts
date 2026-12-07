import { describe, expect, it } from 'vitest';

import {
  resolveOrderCosts,
  summariseCoverage,
  type ItemRow,
  type OverrideRow,
  type ResolveInput,
  type ShopifyCostRow,
} from '../../../src/modules/costs/cost-resolver.js';

const d = (iso: string) => new Date(`${iso}T12:00:00.000Z`);
const line = (over: Partial<ResolveInput['lines'][number]> = {}) => ({
  lineId: 'l1',
  variantId: 'v1',
  productId: 'p1',
  collectionIds: ['c1'],
  quantity: 2,
  revenue: 400,
  ...over,
});
const shopify = (over: Partial<ShopifyCostRow> = {}): ShopifyCostRow => ({
  id: 'sc1',
  variantId: 'v1',
  amount: 50,
  currency: 'EGP',
  effectiveFrom: d('2026-01-01'),
  effectiveUntil: null,
  ...over,
});
const override = (over: Partial<OverrideRow> = {}): OverrideRow => ({
  id: 'o1',
  scopeType: 'VARIANT',
  scopeId: 'v1',
  amount: 70,
  currencyCode: 'EGP',
  effectiveFrom: d('2026-02-01'),
  effectiveUntil: null,
  ...over,
});
const item = (over: Partial<ItemRow> = {}): ItemRow => ({
  id: 'i1',
  itemKey: 'k1',
  version: 1,
  name: 'Box',
  category: 'COGS',
  basis: 'PER_ORDER',
  amount: 8,
  currencyCode: 'EGP',
  scopeType: 'ALL_PRODUCTS',
  scopeId: null,
  effectiveFrom: d('2026-01-01'),
  effectiveUntil: null,
  ...over,
});
const resolve = (over: Partial<ResolveInput> = {}) =>
  resolveOrderCosts({ orderDate: d('2026-03-01'), currency: 'EGP', lines: [line()], shopifyCosts: [], overrides: [], items: [], ...over });

describe('unit COGS', () => {
  it('uses the Shopify cost by default and labels its source and version', () => {
    const r = resolve({ shopifyCosts: [shopify()] });
    expect(r.lines[0]!.cogs).toMatchObject({ status: 'KNOWN', unitCost: 50, total: 100, source: 'SHOPIFY', versionId: 'sc1' });
    expect(r.totals).toMatchObject({ cogsBase: 100, cogsKnownUnits: 2, cogsUnknownUnits: 0 });
  });

  it('lets a Metrico override win over Shopify, and a variant override win over a product override', () => {
    const r = resolve({
      shopifyCosts: [shopify()],
      overrides: [override({ id: 'op', scopeType: 'PRODUCT', scopeId: 'p1', amount: 60 }), override({ id: 'ov', amount: 70 })],
    });
    expect(r.lines[0]!.cogs).toMatchObject({ unitCost: 70, source: 'MANUAL', versionId: 'ov' });
    expect(resolve({ shopifyCosts: [shopify()], overrides: [override({ id: 'op', scopeType: 'PRODUCT', scopeId: 'p1', amount: 60 })] }).lines[0]!.cogs).toMatchObject({ unitCost: 60, versionId: 'op' });
  });

  it('applies a cost only to orders placed on or after its date (changing a cost today does not touch the past)', () => {
    const rows = {
      shopifyCosts: [shopify({ id: 'old', amount: 50, effectiveUntil: d('2026-02-01') }), shopify({ id: 'new', amount: 80, effectiveFrom: d('2026-02-01') })],
    };
    expect(resolve({ ...rows, orderDate: d('2026-01-15') }).lines[0]!.cogs).toMatchObject({ unitCost: 50, versionId: 'old' });
    expect(resolve({ ...rows, orderDate: d('2026-02-01') }).lines[0]!.cogs).toMatchObject({ unitCost: 80, versionId: 'new' });
    expect(resolve({ ...rows, orderDate: d('2026-03-01') }).lines[0]!.cogs).toMatchObject({ unitCost: 80 });
    // An order before any cost existed is Unknown, not zero.
    expect(resolve({ ...rows, orderDate: d('2025-12-01') }).lines[0]!.cogs).toMatchObject({ status: 'UNKNOWN', reason: 'NO_COST', unitCost: null });
  });

  it('falls back to Shopify after an override ends', () => {
    const r = resolve({ shopifyCosts: [shopify()], overrides: [override({ effectiveUntil: d('2026-02-15') })], orderDate: d('2026-03-01') });
    expect(r.lines[0]!.cogs).toMatchObject({ source: 'SHOPIFY', unitCost: 50 });
  });

  it('never converts a cost in another currency and never lets one hide behind another', () => {
    expect(resolve({ shopifyCosts: [shopify({ currency: 'USD' })] }).lines[0]!.cogs).toMatchObject({ status: 'UNKNOWN', reason: 'CURRENCY_MISMATCH' });
    const r = resolve({ shopifyCosts: [shopify()], overrides: [override({ currencyCode: 'USD' })] });
    expect(r.lines[0]!.cogs).toMatchObject({ status: 'UNKNOWN', reason: 'CURRENCY_MISMATCH' });
    expect(r.totals.cogsBase).toBe(0);
  });

  it('is Unknown for a line with no variant', () => {
    expect(resolve({ lines: [line({ variantId: null })] }).lines[0]!.cogs).toMatchObject({ status: 'UNKNOWN', reason: 'NO_VARIANT' });
  });
});

describe('custom items', () => {
  it('adds per-order, per-unit and percent-of-revenue costs, and COGS items add into COGS but stay visible', () => {
    const r = resolve({
      shopifyCosts: [shopify()],
      items: [
        item(),
        item({ id: 'i2', itemKey: 'k2', name: 'Embroidery', basis: 'PER_UNIT', amount: 25, scopeType: 'COLLECTION', scopeId: 'c1' }),
        item({ id: 'i3', itemKey: 'k3', name: 'Packing', category: 'OPERATIONS', basis: 'PERCENT_OF_REVENUE', amount: 5, currencyCode: null }),
      ],
    });
    expect(r.orderItems.map((i) => [i.name, i.amount])).toEqual([['Box', 8]]);
    expect(r.lines[0]!.items.map((i) => [i.name, i.amount])).toEqual([['Embroidery', 50], ['Packing', 20]]);
    expect(r.totals).toMatchObject({ cogsBase: 100, cogsCustom: 58, cogsTotal: 158, otherByCategory: { OPERATIONS: 20 } });
    expect(r.lines[0]!.items[0]).toMatchObject({ source: 'MANUAL', itemKey: 'k2', version: 1 });
  });

  it('applies by scope: product, variant and collection items skip lines outside their scope', () => {
    const items = [
      item({ id: 'a', itemKey: 'a', name: 'A', basis: 'PER_UNIT', scopeType: 'PRODUCT', scopeId: 'p9' }),
      item({ id: 'b', itemKey: 'b', name: 'B', basis: 'PER_UNIT', scopeType: 'VARIANT', scopeId: 'v1' }),
      item({ id: 'c', itemKey: 'c', name: 'C', basis: 'PER_UNIT', scopeType: 'COLLECTION', scopeId: 'c9' }),
    ];
    expect(resolve({ items }).lines[0]!.items.map((i) => i.name)).toEqual(['B']);
  });

  it('counts a scoped per-order item once, and only when the order has a line in scope', () => {
    const scoped = item({ scopeType: 'COLLECTION', scopeId: 'c1' });
    const two = resolve({ items: [scoped], lines: [line(), line({ lineId: 'l2' })] });
    expect(two.orderItems).toHaveLength(1);
    expect(resolve({ items: [scoped], lines: [line({ collectionIds: [] })] }).orderItems).toHaveLength(0);
  });

  it('follows effective dates: an item ended before the order does not apply', () => {
    expect(resolve({ items: [item({ effectiveUntil: d('2026-02-01') })] }).orderItems).toHaveLength(0);
    expect(resolve({ items: [item({ effectiveFrom: d('2026-03-02') })] }).orderItems).toHaveLength(0);
  });

  it('marks a percent item Unknown when line revenue is missing and a money item Unknown on a currency mismatch', () => {
    const r = resolve({
      lines: [line({ revenue: null })],
      items: [item({ basis: 'PERCENT_OF_REVENUE', currencyCode: null, scopeType: 'ALL_PRODUCTS' }), item({ id: 'u', itemKey: 'u', name: 'Usd', basis: 'PER_UNIT', currencyCode: 'USD' })],
    });
    expect(r.lines[0]!.items.map((i) => [i.status, i.reason])).toEqual([['UNKNOWN', 'NO_REVENUE'], ['UNKNOWN', 'CURRENCY_MISMATCH']]);
    expect(r.totals.unknownItems).toBe(2);
  });

  it('two different items on the same scope are additive', () => {
    const r = resolve({ items: [item(), item({ id: 'i2', itemKey: 'k2', name: 'Tape', amount: 2 })] });
    expect(r.totals.cogsCustom).toBe(10);
  });
});

describe('coverage', () => {
  it('reports the share of units and orders with known COGS, and no figure for an empty range', () => {
    const known = resolve({ shopifyCosts: [shopify()] });
    const unknown = resolve({});
    const c = summariseCoverage([known, unknown]);
    expect(c).toMatchObject({ orders: 2, ordersFullyKnown: 1, units: 4, unitsKnown: 2, unitCoverage: 0.5, orderCoverage: 0.5 });
    expect(summariseCoverage([])).toMatchObject({ unitCoverage: null, orderCoverage: null });
  });
});
