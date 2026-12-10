import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { ShippingCostService } from '../../../src/modules/costs/shipping.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const d = (iso: string) => new Date(`${iso}T12:00:00.000Z`);

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({
    data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Ship', myshopifyDomain: `ship-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' },
  });
  storeIds.push(store.id);
  return store.id;
}
async function order(storeId: string, at: string, shipping: number | null, regionKey: string | null) {
  return prisma.order.create({
    data: {
      storeId,
      shopifyOrderId: `gid://shopify/Order/${randomUUID()}`,
      name: '#1',
      shopifyCreatedAt: d(at),
      currencyCode: 'EGP',
      currentShippingAmount: shipping,
      ...(regionKey ? { region: { create: { storeId, status: 'MATCHED', method: 'PROVINCE_CODE', countryCode: 'EG', regionKey } } } : {}),
    },
  });
}
const connectCourier = (storeId: string) =>
  prisma.courierConnection.create({ data: { storeId, provider: 'BOSTA', credentialCiphertext: 'test-ciphertext', status: 'ACTIVE' } });

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.orderRegion.deleteMany({ where: { storeId } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.shippingCostSetting.deleteMany({ where: { storeId } });
    await prisma.courierConnection.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('shipping cost source with a real database (AHM-180)', () => {
  const service = (now = '2026-03-10') => new ShippingCostService(undefined, () => d(now));

  it('a new store has no confirmed setting, defaults to the Shopify charge and prompts setup', async () => {
    const storeId = await setup();
    const s = await service().getSetting(storeId);
    expect(s).toMatchObject({ confirmed: false, needsSetup: true, recommended: 'SHOPIFY_SHIPPING_CHARGE' });
    expect(s.current).toMatchObject({ source: 'SHOPIFY_SHIPPING_CHARGE', isDefault: true });
    expect(s.available).toEqual({ SHOPIFY_SHIPPING_CHARGE: true, MERCHANT_RULE: true, COURIER: false });
  });

  describe.each([
    ['no courier', false],
    ['Bosta connected', true],
  ])('with %s', (_label, hasCourier) => {
    it(hasCourier ? 'allows the courier source and recommends it' : 'refuses the courier source with a clear error', async () => {
      const storeId = await setup();
      if (hasCourier) await connectCourier(storeId);
      const attempt = service().setSetting(storeId, null, { source: 'COURIER' });
      if (hasCourier) {
        await expect(attempt).resolves.toMatchObject({ source: 'COURIER' });
        const s = await service().getSetting(storeId);
        expect(s.recommended).toBe('COURIER');
        expect(s.available.COURIER).toBe(true);
      } else {
        await expect(attempt).rejects.toMatchObject({ code: 'SHIPPING_COURIER_NOT_CONNECTED', statusCode: 422 });
      }
    });

    it('resolves the cost per source', async () => {
      const storeId = await setup();
      if (hasCourier) await connectCourier(storeId);
      const o = await order(storeId, '2026-03-05', 60, 'EG-C');
      await service('2026-03-01').setSetting(storeId, null, { source: 'MERCHANT_RULE', defaultAmount: 50, effectiveFrom: d('2026-03-01') });
      expect(await service().orderShipping(storeId, o.id)).toMatchObject({ source: 'MERCHANT_RULE', cost: 50, profitLoss: 10 });
      if (hasCourier) {
        await service().setSetting(storeId, null, { source: 'COURIER', effectiveFrom: d('2026-03-08') });
        const later = await order(storeId, '2026-03-09', 60, 'EG-C');
        // No shipment linked yet, so the cost is Unknown, not the customer's charge.
        expect(await service().orderShipping(storeId, later.id)).toMatchObject({ source: 'COURIER', cost: null, status: 'UNKNOWN', reason: 'NO_LINKED_SHIPMENT' });
        expect(await service().orderShipping(storeId, o.id)).toMatchObject({ source: 'MERCHANT_RULE', cost: 50 });
      }
    });
  });

  it('switching the source does not change orders before the switch date', async () => {
    const storeId = await setup();
    const early = await order(storeId, '2026-02-10', 40, 'EG-C');
    const late = await order(storeId, '2026-03-05', 40, 'EG-C');
    await service('2026-01-01').setSetting(storeId, null, { source: 'SHOPIFY_SHIPPING_CHARGE', effectiveFrom: d('2026-01-01') });
    await service('2026-03-01').setSetting(storeId, null, { source: 'MERCHANT_RULE', defaultAmount: 70, effectiveFrom: d('2026-03-01') });
    expect(await service().orderShipping(storeId, early.id)).toMatchObject({ source: 'SHOPIFY_SHIPPING_CHARGE', cost: 40, profitLoss: 0 });
    expect(await service().orderShipping(storeId, late.id)).toMatchObject({ source: 'MERCHANT_RULE', cost: 70, profitLoss: -30 });
    const history = (await service().getSetting(storeId)).history;
    expect(history).toHaveLength(2);
    expect(history[1]!.effectiveUntil).toEqual(d('2026-03-01'));
  });

  it('uses a region rate, falls back to the default for an unknown region, and labels the fallback', async () => {
    const storeId = await setup();
    const cairo = await order(storeId, '2026-03-05', 60, 'EG-C');
    const unknown = await order(storeId, '2026-03-05', 60, null);
    await service().setSetting(storeId, null, {
      source: 'MERCHANT_RULE',
      defaultAmount: 80,
      rates: [{ regionKey: 'EG-C', amount: 45 }],
      effectiveFrom: d('2026-03-01'),
    });
    expect(await service().orderShipping(storeId, cairo.id)).toMatchObject({ cost: 45, usedDefaultRate: false });
    const fallback = await service().orderShipping(storeId, unknown.id);
    expect(fallback).toMatchObject({ cost: 80, usedDefaultRate: true });
    expect(fallback.sourceLabel).toContain('region unknown');
  });

  it('summarises the period with free-shipping losses and counts Unknown orders', async () => {
    const storeId = await setup();
    await order(storeId, '2026-03-05', 0, 'EG-C');
    await order(storeId, '2026-03-06', 100, 'EG-C');
    await order(storeId, '2026-03-07', null, 'EG-C');
    await service().setSetting(storeId, null, { source: 'MERCHANT_RULE', defaultAmount: 50, effectiveFrom: d('2026-03-01') });
    const s = await service().summary(storeId, { days: 28 });
    expect(s).toMatchObject({ orders: 3, knownOrders: 3, charged: 100, knownCost: 150, lossOrders: 1, shippingLoss: -50, profitLoss: 0 });
  });

  it('refuses invalid sources and orderings', async () => {
    const storeId = await setup();
    await expect(
      service().setSetting(storeId, null, { source: 'MERCHANT_RULE', defaultAmount: 50, rates: [{ regionKey: 'XX-ZZ', amount: 1 }] }),
    ).rejects.toMatchObject({ code: 'SHIPPING_UNKNOWN_REGION' });
    await service().setSetting(storeId, null, { source: 'SHOPIFY_SHIPPING_CHARGE', effectiveFrom: d('2026-03-01') });
    await expect(service().setSetting(storeId, null, { source: 'MERCHANT_RULE', defaultAmount: 1, effectiveFrom: d('2026-02-01') })).rejects.toMatchObject({
      code: 'SHIPPING_VERSION_ORDER',
    });
  });

  it('hides another store order', async () => {
    const a = await setup();
    const b = await setup();
    const o = await order(a, '2026-03-05', 10, null);
    await expect(service().orderShipping(b, o.id)).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' });
  });
});
