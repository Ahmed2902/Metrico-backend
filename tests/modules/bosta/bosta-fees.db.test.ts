import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { bostaFeeSettingsSchema } from '../../../src/modules/bosta/bosta.fees.js';
import { BostaConnectionRepository } from '../../../src/modules/bosta/connection/bosta-connection.repository.js';
import { BostaSyncRepository } from '../../../src/modules/bosta/sync/bosta-sync.repository.js';
import { BostaSyncService } from '../../../src/modules/bosta/sync/bosta-sync.service.js';
import { BostaWebhookRepository } from '../../../src/modules/bosta/webhook/bosta-webhook.repository.js';
import { CourierFeeRepository } from '../../../src/modules/costs/courier-fee.repository.js';
import { encryptSecret } from '../../../src/modules/integrations/index.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);

async function setup(currencyCode = 'EGP') {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Fees', myshopifyDomain: `fees-${unique}.myshopify.com`, currencyCode, ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const connection = await prisma.courierConnection.create({ data: { storeId: store.id, provider: 'BOSTA', status: 'ACTIVE', credentialCiphertext: encryptSecret('KEY-12345678') } });
  const parcel = (id: string, data: object = {}) =>
    prisma.courierShipment.create({ data: { storeId: store.id, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: id, trackingNumber: `t-${id}`, kind: 'FORWARD', rawType: 'SEND', status: 'DELIVERED', rawState: '45', statusOccurredAt: daysAgo(1), lastSeenAt: new Date(), ...data } });
  const read = (id: string) => prisma.courierShipment.findFirstOrThrow({ where: { storeId: store.id, providerShipmentId: id } });
  const sync = (answer: (tracking: string) => object) => {
    const getDelivery = vi.fn(async (_auth: unknown, tracking: string) => answer(tracking));
    return { getDelivery, run: () => new BostaSyncService(new BostaSyncRepository(), new BostaWebhookRepository(), { getDelivery } as never).syncStore(store.id) };
  };
  return { store, connection, parcel, read, sync };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0))
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.courierShipmentEvent.deleteMany({ where: { storeId } });
      await tx.courierShipment.deleteMany({ where: { storeId } });
      await tx.courierConnection.deleteMany({ where: { storeId } });
      await tx.order.deleteMany({ where: { storeId } });
      await tx.store.delete({ where: { id: storeId } });
    });
});

describeDatabase('Bosta fees', () => {
  it('reads the fee of a delivered parcel once, by its tracking number', async () => {
    const { parcel, read, sync } = await setup();
    await parcel('a');
    const { getDelivery, run } = sync(() => ({ id: 'a', state: 45, type: 'SEND', fee: 63.949, attempts: 2, createdAt: daysAgo(3) }));
    await run();
    expect(getDelivery).toHaveBeenCalledWith(expect.anything(), 't-a');
    const row = await read('a');
    expect(row).toMatchObject({ feeFinal: true, currencyCode: 'EGP', deliveryAttempts: 2, codFeeAmount: null });
    expect(Number(row.shippingFeeAmount)).toBe(63.949);
    await run();
    expect(getDelivery).toHaveBeenCalledTimes(1);
  });

  it('asks again a day later while there is no fee, and once for a parcel that ended long ago', async () => {
    const { parcel, read, sync } = await setup();
    await parcel('new');
    await parcel('old', { statusOccurredAt: daysAgo(90) });
    await parcel('tried', { statusOccurredAt: daysAgo(90), feeCheckedAt: daysAgo(5) });
    const { getDelivery, run } = sync(() => ({ state: 45, type: 'SEND' }));
    await run();
    expect(getDelivery.mock.calls.map((c) => c[1])).toEqual(['t-new', 't-old']);
    expect(await read('new')).toMatchObject({ shippingFeeAmount: null, feeFinal: false });
    await run();
    expect(getDelivery).toHaveBeenCalledTimes(2);
    await prisma.courierShipment.updateMany({ where: { feeCheckedAt: { not: null }, providerShipmentId: { in: ['new', 'old'] } }, data: { feeCheckedAt: daysAgo(2) } });
    await run();
    expect(getDelivery.mock.calls.map((c) => c[1])).toEqual(['t-new', 't-old', 't-new']);
  });

  it('keeps the fee of an open parcel as not final, reads it again when it ends, and never takes 0 for a price before that', async () => {
    const { store, connection, parcel, read, sync } = await setup();
    await parcel('open', { status: 'IN_TRANSIT', rawState: '30', lastSeenAt: daysAgo(1) });
    await parcel('zero', { status: 'IN_TRANSIT', rawState: '30', lastSeenAt: daysAgo(1) });
    await sync((t) => ({ state: 30, type: 'SEND', fee: t === 't-zero' ? 0 : 50 })).run();
    expect(await read('open')).toMatchObject({ feeFinal: false });
    expect(Number((await read('open')).shippingFeeAmount)).toBe(50);
    expect((await read('zero')).shippingFeeAmount).toBeNull();
    // The webhook says it was delivered: no fee in it, so the earlier one stays until the parcel is read again.
    await new BostaWebhookRepository().applyUpdate({ storeId: store.id, connectionId: connection.id, providerShipmentId: 'open', rawType: 'SEND', rawState: '45', kind: 'FORWARD', status: 'DELIVERED', occurredAt: new Date(), evidence: {}, raw: {} });
    expect(await read('open')).toMatchObject({ status: 'DELIVERED', feeFinal: false, feeCheckedAt: null });
    await sync(() => ({ state: 45, type: 'SEND', fee: 70 })).run();
    expect(await read('open')).toMatchObject({ feeFinal: true });
    expect(Number((await read('open')).shippingFeeAmount)).toBe(70);
  });

  it('never puts the answer about another parcel on this one', async () => {
    const { parcel, read, sync } = await setup();
    await parcel('a');
    expect(await sync(() => ({ id: 'b', state: 46, type: 'SEND', fee: 99 })).run()).toMatchObject({ failed: 1 });
    expect(await read('a')).toMatchObject({ status: 'DELIVERED', shippingFeeAmount: null });
  });

  it('keeps what the merchant says about the fees, and brings the stored parcels in line', async () => {
    const { store, parcel, read } = await setup('USD');
    const repository = new BostaConnectionRepository();
    await parcel('a', { shippingFeeAmount: 60 });
    await parcel('b');
    expect((await repository.find(store.id))!.fees).toEqual({ vat: null, vatPercent: null, codFeeIncluded: null, currencyCode: null, currency: null });
    expect(await repository.saveFees(store.id, { vat: 'ON_TOP', vatPercent: 14, codFeeIncluded: true, currencyCode: 'EGP' })).toBe(true);
    expect((await repository.find(store.id))!.fees).toEqual({ vat: 'ON_TOP', vatPercent: 14, codFeeIncluded: true, currencyCode: 'EGP', currency: 'EGP' });
    const a = await read('a');
    expect(a.currencyCode).toBe('EGP');
    expect(Number(a.codFeeAmount)).toBe(0);
    // No fee known: there is no collection fee to speak of either.
    expect((await read('b')).codFeeAmount).toBeNull();
    await repository.saveFees(store.id, { vat: null, vatPercent: null, codFeeIncluded: false, currencyCode: null });
    expect(await read('a')).toMatchObject({ currencyCode: null, codFeeAmount: null });
    expect(await repository.feeCounts((await repository.find(store.id))!.id)).toEqual({ finishedParcels: 2, withFee: 1, withoutFee: 1 });
  });

  it('counts the VAT on the fee as a cost only when the business does not get it back', async () => {
    const { store, connection, parcel } = await setup();
    await prisma.courierConnection.update({ where: { id: connection.id }, data: { feeVat: 'ON_TOP', feeVatPercent: 14 } });
    const order = await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#1', shopifyCreatedAt: new Date(), currencyCode: 'EGP' } as never });
    await parcel('a', { shippingFeeAmount: 100, currencyCode: 'EGP', linkedOrderId: order.id });
    const cost = async () => (await new CourierFeeRepository().shipmentsByOrder(store.id, [order.id])).get(order.id)![0]!.shippingFee;
    expect(await cost()).toBe(100);
    await prisma.store.update({ where: { id: store.id }, data: { getsVatBack: false } });
    expect(await cost()).toBe(114);
    await prisma.store.update({ where: { id: store.id }, data: { getsVatBack: true } });
    expect(await cost()).toBe(100);
  });
});

describe('the Bosta fee settings', () => {
  it('asks for a percent exactly when there is VAT', () => {
    const base = { codFeeIncluded: null };
    expect(bostaFeeSettingsSchema.safeParse({ ...base, vat: 'ON_TOP', vatPercent: 14 }).success).toBe(true);
    expect(bostaFeeSettingsSchema.safeParse({ ...base, vat: 'ON_TOP' }).success).toBe(false);
    expect(bostaFeeSettingsSchema.safeParse({ ...base, vat: 'NONE', vatPercent: 14 }).success).toBe(false);
    expect(bostaFeeSettingsSchema.safeParse({ ...base, vat: null }).success).toBe(true);
    expect(bostaFeeSettingsSchema.safeParse({ ...base, vat: 'NONE', currencyCode: 'USD' }).success).toBe(false);
  });
});
