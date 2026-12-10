import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';

import { app } from '../../../src/app.js';
import { prisma } from '../../../src/lib/prisma.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';
import {
  ORDER_DETAILS_QUERY,
  ORDER_HISTORY_BULK_QUERY,
} from '../../../src/modules/shopify/order/shopify-order.queries.js';
import {
  withOrderRegionFields,
  withoutOrderRegionFields,
} from '../../../src/modules/shopify/order/shopify-order.region-fields.js';
import { ShopifyOrderRepository } from '../../../src/modules/shopify/order/shopify-order.repository.js';
import { shopifyOrderHeaderSchema } from '../../../src/modules/shopify/order/shopify-order.schema.js';
import type { ShopifyImportedOrder } from '../../../src/modules/shopify/order/shopify-order.types.js';
import { RegionService } from '../../../src/modules/regions/region.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const created: string[] = [];
const money = (amount: string) => ({ shopMoney: { amount, currencyCode: 'EGP' }, presentmentMoney: { amount, currencyCode: 'EGP' } });

describe('region fields in the order queries (AHM-192)', () => {
  it('adds only region fields, once, to both order queries, and can take them out again', () => {
    for (const query of [ORDER_DETAILS_QUERY, ORDER_HISTORY_BULK_QUERY]) {
      expect(query).not.toContain('shippingAddress');
      const withRegion = withOrderRegionFields(query);
      expect(withRegion.match(/shippingAddress/g)).toHaveLength(1);
      expect(withRegion).toContain('shippingAddress { countryCode province provinceCode city }');
      for (const forbidden of ['address1', 'address2', 'phone', 'firstName', 'lastName', 'zip', 'latitude']) expect(withRegion).not.toContain(forbidden);
      expect(withOrderRegionFields(withRegion)).toBe(withRegion);
      expect(withoutOrderRegionFields(withRegion).replace(/\s+/g, ' ')).toBe(query.replace(/\s+/g, ' '));
    }
  });

  it('drops any other address key from the parsed order, so a street address cannot get through', () => {
    const parsed = shopifyOrderHeaderSchema.safeParse({
      id: 'gid://shopify/Order/1',
      name: '#1',
      createdAt: '2026-08-01T10:00:00.000Z',
      test: false,
      currencyCode: 'EGP',
      currentSubtotalPriceSet: money('1'),
      currentShippingPriceSet: money('1'),
      currentTotalDiscountsSet: money('0'),
      currentTotalTaxSet: money('0'),
      currentTotalPriceSet: money('1'),
      shippingAddress: { countryCode: 'EG', province: 'Cairo', provinceCode: 'C', city: 'Maadi', address1: '1 Secret St', phone: '+20100', firstName: 'Ann' },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.shippingAddress).toEqual({ countryCode: 'EG', province: 'Cairo', provinceCode: 'C', city: 'Maadi' });
  });
});

async function newStore() {
  const unique = randomUUID();
  const s = await prisma.store.create({
    data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Regions', myshopifyDomain: `reg-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' },
  });
  created.push(s.id);
  return s;
}
function order(id: string, address: ShopifyImportedOrder['shippingAddress'], at = '2026-12-01T10:00:00.000Z'): ShopifyImportedOrder {
  return {
    id: `gid://shopify/Order/${id}`,
    name: `#${id}`,
    createdAt: at,
    updatedAt: at,
    test: false,
    currencyCode: 'EGP',
    currentSubtotalPriceSet: money('100'),
    currentShippingPriceSet: money('0'),
    currentTotalDiscountsSet: money('0'),
    currentTotalTaxSet: money('0'),
    currentTotalPriceSet: money('100'),
    discountCodes: [],
    refunds: [],
    lineItems: [],
    ...(address !== undefined ? { shippingAddress: address } : {}),
  } as ShopifyImportedOrder;
}

afterEach(async () => {
  for (const storeId of created.splice(0)) {
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('order region persistence and summary (AHM-192)', () => {
  it('stores the normalised region with the raw values, updates it on re-sync, and keeps the street out of raw JSON', async () => {
    const store = await newStore();
    const repository = new ShopifyOrderRepository();
    const first = await repository.upsertOrderWithLineItems(store.id, order('1', { countryCode: 'EG', province: 'القاهرة', provinceCode: null, city: 'Maadi' }));
    const row = await prisma.orderRegion.findUniqueOrThrow({ where: { orderId: first!.id } });
    expect(row).toMatchObject({ status: 'MATCHED', method: 'PROVINCE_NAME', regionKey: 'EG-C', rawProvince: 'القاهرة', rawCity: 'Maadi', countryCode: 'EG' });
    const raw = (await prisma.order.findUniqueOrThrow({ where: { id: first!.id } })).rawJson as Record<string, unknown>;
    expect(raw).not.toHaveProperty('shippingAddress');

    // The customer corrects the address: one row, updated.
    await repository.upsertOrderWithLineItems(store.id, order('1', { countryCode: 'EG', province: 'Giza', provinceCode: 'GZ', city: null }));
    expect(await prisma.orderRegion.count({ where: { orderId: first!.id } })).toBe(1);
    expect(await prisma.orderRegion.findUniqueOrThrow({ where: { orderId: first!.id } })).toMatchObject({ regionKey: 'EG-GZ', method: 'PROVINCE_CODE' });

    // A sync that did not ask for the address leaves the region alone.
    await repository.upsertOrderWithLineItems(store.id, order('1', undefined));
    expect(await prisma.orderRegion.findUniqueOrThrow({ where: { orderId: first!.id } })).toMatchObject({ regionKey: 'EG-GZ' });
  });

  it('records an order with no address as Unknown region instead of guessing', async () => {
    const store = await newStore();
    const saved = await new ShopifyOrderRepository().upsertOrderWithLineItems(store.id, order('2', null));
    expect(await prisma.orderRegion.findUniqueOrThrow({ where: { orderId: saved!.id } })).toMatchObject({ status: 'UNKNOWN', regionKey: null, method: 'NONE' });
  });

  it('summarises orders per region with names and counts only, and shows the not-synced gap', async () => {
    const store = await newStore();
    const repository = new ShopifyOrderRepository();
    await repository.upsertOrderWithLineItems(store.id, order('10', { countryCode: 'EG', province: 'Cairo' }));
    await repository.upsertOrderWithLineItems(store.id, order('11', { countryCode: 'EG', province: 'Cairo' }));
    await repository.upsertOrderWithLineItems(store.id, order('12', { countryCode: 'EG', province: 'Giza' }));
    await repository.upsertOrderWithLineItems(store.id, order('13', { countryCode: 'EG', province: 'Narnia' }));
    await repository.upsertOrderWithLineItems(store.id, order('14', undefined)); // synced without the address
    const out = await new RegionService(undefined, () => new Date('2026-12-02T10:00:00Z')).summary(store.id, { days: 7 });
    expect(out.orders).toBe(5);
    expect(out.regions).toEqual([
      { key: 'EG-C', name: 'Cairo', nameAr: 'القاهرة', orders: 2 },
      { key: 'EG-GZ', name: 'Giza', nameAr: 'الجيزة', orders: 1 },
    ]);
    expect(out.unknownRegion).toEqual({ name: 'Unknown region', orders: 2, notSynced: 1 });
    expect(JSON.stringify(out)).not.toMatch(/gid:\/\/|#1/);
  });

  it('serves the hierarchy and summary to a member, and nothing to a stranger or a visitor', async () => {
    const store = await newStore();
    const member = `Bearer ${await issueAccessToken(randomUUID(), [{ storeId: store.id, role: 'ANALYST' }])}`;
    expect((await request(app).get(`/v1/stores/${store.id}/regions/hierarchy`)).status).toBe(401);
    const h = await request(app).get(`/v1/stores/${store.id}/regions/hierarchy`).set('authorization', member);
    expect(h.status).toBe(200);
    expect(h.body.countries[0].governorates).toHaveLength(27);
    expect((await request(app).get(`/v1/stores/${store.id}/regions/summary?days=7`).set('authorization', member)).status).toBe(200);
    const stranger = `Bearer ${await issueAccessToken(randomUUID(), [{ storeId: randomUUID(), role: 'OWNER' }])}`;
    expect((await request(app).get(`/v1/stores/${store.id}/regions/summary`).set('authorization', stranger)).status).toBe(404);
  });
});
