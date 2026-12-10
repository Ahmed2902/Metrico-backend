import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { CourierFeeCheckService } from '../../../src/modules/costs/courier-fee-check.service.js';
import { CourierRateCardService } from '../../../src/modules/costs/courier-rate-card.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = () => new Date('2026-12-10T10:00:00Z');

async function setup(courier = true) {
  const unique = randomUUID();
  const store = await prisma.store.create({
    data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Fee check', myshopifyDomain: `fee-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' },
  });
  storeIds.push(store.id);
  const connection = courier ? await prisma.courierConnection.create({ data: { storeId: store.id, provider: 'BOSTA', credentialCiphertext: 'x', status: 'ACTIVE', createdAt: new Date('2026-11-01T00:00:00Z') } }) : null;
  return { storeId: store.id, connectionId: connection?.id ?? null };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.courierShipmentOrderLink.deleteMany({ where: { storeId } });
      await tx.courierShipment.updateMany({ where: { storeId }, data: { linkedOrderId: null } });
      await tx.courierShipmentEvent.deleteMany({ where: { storeId } });
      await tx.courierShipment.deleteMany({ where: { storeId } });
      await tx.courierConnection.deleteMany({ where: { storeId } });
      await tx.courierRateCard.deleteMany({ where: { storeId } });
      await tx.orderRegion.deleteMany({ where: { storeId } });
      await tx.order.deleteMany({ where: { storeId } });
      await tx.store.delete({ where: { id: storeId } });
    });
  }
});

describeDatabase('courier rate card and fee check with a real database (AHM-275)', () => {
  const cards = () => new CourierRateCardService(undefined, NOW);
  const check = () => new CourierFeeCheckService(undefined, undefined, NOW);

  const mkOrder = (storeId: string, name: string, regionKey: string) =>
    prisma.order.create({
      data: {
        storeId, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name, shopifyCreatedAt: new Date('2026-12-01T10:00:00Z'), currencyCode: 'EGP',
        region: { create: { storeId, status: 'MATCHED', method: 'PROVINCE_CODE', countryCode: 'EG', regionKey } },
      },
    });
  const mkShipment = (s: { storeId: string; connectionId: string | null }, orderId: string | null, over: Record<string, unknown> = {}) =>
    prisma.courierShipment.create({
      data: {
        storeId: s.storeId, courierConnectionId: s.connectionId!, provider: 'BOSTA', providerShipmentId: randomUUID(), kind: 'FORWARD', status: 'DELIVERED',
        statusOccurredAt: new Date('2026-12-04T09:00:00Z'), createdAt: new Date('2026-12-02T10:00:00Z'), linkedOrderId: orderId, shippingFeeAmount: '60', currencyCode: 'EGP', ...over,
      },
    });

  it('stores a card, versions it, and refuses a card that starts before the current one', async () => {
    const s = await setup();
    const empty = await cards().get(s.storeId);
    expect(empty).toMatchObject({ configured: false, needsRateCard: true, courierConnected: true });

    const first = await cards().set(s.storeId, null, { deliveryFee: 60, returnFee: 30, codPercent: 2, regions: [{ regionKey: 'EG-ALX', deliveryFee: 80 }], effectiveFrom: new Date('2026-11-01T00:00:00Z') });
    expect(first.current).toMatchObject({ currencyCode: 'EGP', defaults: { deliveryFee: 60, returnFee: 30, codFlat: null, codPercent: 2 }, regions: { 'EG-ALX': { deliveryFee: 80 } } });

    await cards().set(s.storeId, null, { deliveryFee: 70, effectiveFrom: new Date('2026-12-05T00:00:00Z') });
    const rows = await prisma.courierRateCard.findMany({ where: { storeId: s.storeId }, orderBy: { effectiveFrom: 'asc' } });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.effectiveUntil?.toISOString()).toBe('2026-12-05T00:00:00.000Z');
    expect(rows[1]!.effectiveUntil).toBeNull();
    await expect(cards().set(s.storeId, null, { deliveryFee: 1, effectiveFrom: new Date('2026-12-01T00:00:00Z') })).rejects.toMatchObject({ code: 'RATE_CARD_VERSION_ORDER' });
    await expect(cards().set(s.storeId, null, { deliveryFee: 1, regions: [{ regionKey: 'XX-ZZ', deliveryFee: 1 }], effectiveFrom: new Date('2026-12-09T00:00:00Z') })).rejects.toMatchObject({ code: 'RATE_CARD_UNKNOWN_REGION' });
  });

  it('flags a zone-tier delivery fee, a COD overcharge and a double return charge from stored shipments', async () => {
    const s = await setup();
    await cards().set(s.storeId, null, { deliveryFee: 60, returnFee: 30, codPercent: 2, regions: [{ regionKey: 'EG-ALX', deliveryFee: 80 }], effectiveFrom: new Date('2026-11-01T00:00:00Z') });
    const cairo = await mkOrder(s.storeId, '#1', 'EG-C');
    const alex = await mkOrder(s.storeId, '#2', 'EG-ALX');
    const refused = await mkOrder(s.storeId, '#3', 'EG-C');
    await mkShipment(s, cairo.id, { shippingFeeAmount: '90', codAmount: '1000', codFeeAmount: '35' });
    await mkShipment(s, alex.id, { shippingFeeAmount: '80', codAmount: '500', codFeeAmount: '10' });
    await mkShipment(s, refused.id, { kind: 'RETURN_TO_SENDER', status: 'RETURNED', shippingFeeAmount: '30', createdAt: new Date('2026-12-03T10:00:00Z') });
    await mkShipment(s, refused.id, { kind: 'RETURN_TO_SENDER', status: 'RETURNED', shippingFeeAmount: '30', createdAt: new Date('2026-12-06T10:00:00Z') });
    // Outside the window, and a parcel the courier gave no fee for: neither is read as an overcharge.
    await mkShipment(s, cairo.id, { shippingFeeAmount: '500', createdAt: new Date('2026-10-01T10:00:00Z') });
    await mkShipment(s, alex.id, { shippingFeeAmount: null, codFeeAmount: null });

    const out = await check().read(s.storeId, { days: 30 });
    expect(out.state).toBe('CHECKED');
    expect(out.flags.map((f) => [f.type, f.orderName, f.expected, f.charged, f.difference]).sort()).toEqual(
      [
        ['COD_FEE_ABOVE_RATE', '#1', 20, 35, 15],
        ['DELIVERY_FEE_ABOVE_RATE', '#1', 60, 90, 30],
        ['DUPLICATE_RETURN_CHARGE', '#3', 0, 30, 30],
      ].sort(),
    );
    expect(out.flags.find((f) => f.type === 'DELIVERY_FEE_ABOVE_RATE')).toMatchObject({ regionName: 'Cairo', regionKey: 'EG-C', trackingNumber: null });
    expect(out.totals.byCurrency).toEqual([{ currencyCode: 'EGP', flags: 3, overcharged: 75 }]);
    expect(out.verification.label).toBe('Built, mocked');
  });

  it('with a courier and no rate card, nothing is flagged and the merchant is asked for one; without a courier it says so', async () => {
    const withCourier = await setup();
    const order = await mkOrder(withCourier.storeId, '#1', 'EG-C');
    await mkShipment(withCourier, order.id, { shippingFeeAmount: '999' });
    expect(await check().read(withCourier.storeId, { days: 30 })).toMatchObject({ state: 'NO_RATE_CARD', flags: [], needsRateCard: true });

    const none = await setup(false);
    expect(await check().read(none.storeId, { days: 30 })).toMatchObject({ state: 'NO_COURIER', flags: [] });
  });

  it('checks each parcel against the card in force when it was created', async () => {
    const s = await setup();
    await cards().set(s.storeId, null, { deliveryFee: 100, effectiveFrom: new Date('2026-11-01T00:00:00Z') });
    await cards().set(s.storeId, null, { deliveryFee: 60, effectiveFrom: new Date('2026-12-01T00:00:00Z') });
    const a = await mkOrder(s.storeId, '#1', 'EG-C');
    const b = await mkOrder(s.storeId, '#2', 'EG-C');
    await mkShipment(s, a.id, { shippingFeeAmount: '90', createdAt: new Date('2026-11-20T10:00:00Z') });
    await mkShipment(s, b.id, { shippingFeeAmount: '90', createdAt: new Date('2026-12-03T10:00:00Z') });
    const out = await check().read(s.storeId, { days: 30 });
    expect(out.flags).toHaveLength(1);
    expect(out.flags[0]).toMatchObject({ orderName: '#2', expected: 60 });
  });
});
