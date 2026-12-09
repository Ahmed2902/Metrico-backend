import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { InventoryMarginRepository, MIN_UNITS_FOR_MARGIN } from '../../../src/modules/inventory/inventory-margin.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const at = (iso: string) => new Date(iso);
const FROM = at('2026-01-01T00:00:00Z');
const TO = at('2026-03-10T00:00:00Z');

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.orderLineEconomics.deleteMany({ where: { storeId } });
    await prisma.orderLineItem.deleteMany({ where: { order: { storeId } } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.productVariant.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

async function fixture() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Unit margin', myshopifyDomain: `um-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'UTC' } });
  storeIds.push(store.id);
  const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `gid://shopify/Product/${randomUUID()}`, title: 'Shirt', status: 'ACTIVE' } });
  const variant = () => prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `gid://shopify/ProductVariant/${randomUUID()}`, title: 'L' } });
  const sale = async (variantId: string, iso: string, units: number, revenueNet: number | null, cogsNet: number | null, extra: { unitsRefunded?: number; currency?: string; cancelled?: boolean } = {}) => {
    const o = await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#1', shopifyCreatedAt: at(iso), currencyCode: extra.currency ?? 'EGP', currentTotalAmount: 100, ...(extra.cancelled ? { cancelledAt: at(iso) } : {}) } });
    const item = await prisma.orderLineItem.create({ data: { orderId: o.id, productId: product.id, shopifyLineItemId: `gid://shopify/LineItem/${randomUUID()}`, title: 'x', quantity: units, currentQuantity: units } });
    await prisma.orderLineEconomics.create({ data: { storeId: store.id, orderId: o.id, orderLineItemId: item.id, productId: product.id, variantId, orderedAt: at(iso), currency: extra.currency ?? 'EGP', unitsSold: units, unitsRefunded: extra.unitsRefunded ?? 0, unitsReversed: 0, revenueNet, cogsNet } });
  };
  return { store, variant, sale };
}

describeDatabase('InventoryMarginRepository (AHM-253)', () => {
  it('gives what one unit leaves after product cost, per variant, from costed sales only', async () => {
    const { store, variant, sale } = await fixture();
    const a = await variant();
    await sale(a.id, '2026-02-01T10:00:00Z', 4, 800, 400); // 100 a unit
    await sale(a.id, '2026-02-02T10:00:00Z', 4, 800, 400);
    await sale(a.id, '2026-02-03T10:00:00Z', 10, 2000, null); // no cost known: left out
    await sale(a.id, '2026-02-04T10:00:00Z', 3, 600, 300, { cancelled: true }); // cancelled: left out
    await sale(a.id, '2026-02-05T10:00:00Z', 3, 600, 300, { currency: 'USD' }); // another currency: left out
    const rows = await new InventoryMarginRepository().unitContribution(store.id, 'EGP', FROM, TO);
    expect(rows).toEqual([{ variantId: a.id, amount: 100, netUnits: 8 }]);
  });

  it('counts net units after refunds and leaves out a variant with too few costed units', async () => {
    const { store, variant, sale } = await fixture();
    const a = await variant();
    const b = await variant();
    await sale(a.id, '2026-02-01T10:00:00Z', 10, 600, 300, { unitsRefunded: 4 }); // 6 net units, 300 left → 50 a unit
    await sale(b.id, '2026-02-01T10:00:00Z', MIN_UNITS_FOR_MARGIN - 1, 400, 100);
    const rows = await new InventoryMarginRepository().unitContribution(store.id, 'EGP', FROM, TO);
    expect(rows).toEqual([{ variantId: a.id, amount: 50, netUnits: 6 }]);
  });

  it('only reads the window asked for', async () => {
    const { store, variant, sale } = await fixture();
    const a = await variant();
    await sale(a.id, '2025-06-01T10:00:00Z', 10, 1000, 500);
    expect(await new InventoryMarginRepository().unitContribution(store.id, 'EGP', FROM, TO)).toEqual([]);
  });
});
