import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { shipmentLinkService } from '../../../src/modules/shipments/shipment-link.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];

async function store() {
  const unique = randomUUID();
  const s = await prisma.store.create({
    data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Link test', myshopifyDomain: `link-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' },
  });
  storeIds.push(s.id);
  const connection = await prisma.courierConnection.create({ data: { storeId: s.id, provider: 'BOSTA', credentialCiphertext: 'x' } });
  return { storeId: s.id, connectionId: connection.id };
}
const order = (storeId: string, name: string, numeric = randomUUID()) =>
  prisma.order.create({ data: { storeId, shopifyOrderId: `gid://shopify/Order/${numeric}`, name, shopifyCreatedAt: new Date('2026-12-01T10:00:00Z'), currencyCode: 'EGP' } });
const shipment = (s: { storeId: string; connectionId: string }, reference: string | null, id = randomUUID()) =>
  prisma.courierShipment.create({ data: { storeId: s.storeId, courierConnectionId: s.connectionId, provider: 'BOSTA', providerShipmentId: id, merchantReference: reference } });

async function purge(storeId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
    await tx.courierShipmentOrderLink.deleteMany({ where: { storeId } });
    await tx.courierShipment.updateMany({ where: { storeId }, data: { linkedOrderId: null } });
    await tx.courierShipmentEvent.deleteMany({ where: { storeId } });
    await tx.courierShipment.deleteMany({ where: { storeId } });
    await tx.courierConnection.deleteMany({ where: { storeId } });
    await tx.order.deleteMany({ where: { storeId } });
    await tx.store.delete({ where: { id: storeId } });
  });
}
afterEach(async () => {
  for (const id of storeIds.splice(0)) await purge(id);
});

describeDatabase('shipment matching and linking (AHM-208)', () => {
  it('links on an exact unique reference, with audit evidence and no actor', async () => {
    const s = await store();
    const o = await order(s.storeId, '#1042');
    const sh = await shipment(s, '1042');
    expect(await shipmentLinkService.autoMatch(s.storeId, sh.id)).toBe('LINK');
    expect((await prisma.courierShipment.findUniqueOrThrow({ where: { id: sh.id } })).linkedOrderId).toBe(o.id);
    const [row] = await shipmentLinkService.history(s.storeId, sh.id);
    expect(row).toMatchObject({ action: 'LINKED', method: 'AUTO_EXACT', actorUserId: null, evidence: { reference: '1042', matchedOn: 'name' } });
  });

  it('links the reference of the Bosta Shopify app, and only for this shop', async () => {
    const s = await store();
    const handle = (await prisma.store.findUniqueOrThrow({ where: { id: s.storeId } })).myshopifyDomain.replace('.myshopify.com', '');
    const o = await order(s.storeId, '#1042');
    const sh = await shipment(s, `${handle}:#1042`);
    expect(await shipmentLinkService.autoMatch(s.storeId, (await shipment(s, 'another-shop:#1042')).id)).toBe('NO_ORDER');
    const twin = await shipment(s, '1042');
    expect(await shipmentLinkService.autoMatch(s.storeId, sh.id)).toBe('AMBIGUOUS_SHIPMENT');
    expect(await shipmentLinkService.autoMatch(s.storeId, twin.id)).toBe('AMBIGUOUS_SHIPMENT');
    await prisma.courierShipment.delete({ where: { id: twin.id } });
    expect(await shipmentLinkService.autoMatch(s.storeId, sh.id)).toBe('LINK');
    expect((await prisma.courierShipment.findUniqueOrThrow({ where: { id: sh.id } })).linkedOrderId).toBe(o.id);
    expect((await shipmentLinkService.history(s.storeId, sh.id))[0]).toMatchObject({ evidence: { reference: '1042', matchedOn: 'name' } });
  });

  it('matches the numeric Shopify order id too', async () => {
    const s = await store();
    const o = await order(s.storeId, '#7', '555001');
    const sh = await shipment(s, '555001');
    expect(await shipmentLinkService.autoMatch(s.storeId, sh.id)).toBe('LINK');
    expect((await prisma.courierShipment.findUniqueOrThrow({ where: { id: sh.id } })).linkedOrderId).toBe(o.id);
  });

  it('does not link without a reference, with an unknown reference, or when the match is ambiguous', async () => {
    const s = await store();
    await order(s.storeId, '#1', 'a1');
    await order(s.storeId, '1', 'a2'); // two orders normalise to "1"
    expect(await shipmentLinkService.autoMatch(s.storeId, (await shipment(s, null)).id)).toBe('NO_REFERENCE');
    expect(await shipmentLinkService.autoMatch(s.storeId, (await shipment(s, '404')).id)).toBe('NO_ORDER');
    expect(await shipmentLinkService.autoMatch(s.storeId, (await shipment(s, '1')).id)).toBe('AMBIGUOUS_ORDER');
    await order(s.storeId, '#9', 'a9');
    const a = await shipment(s, '9');
    const b = await shipment(s, '#9');
    expect(await shipmentLinkService.autoMatch(s.storeId, a.id)).toBe('AMBIGUOUS_SHIPMENT');
    expect(await shipmentLinkService.autoMatch(s.storeId, b.id)).toBe('AMBIGUOUS_SHIPMENT');
    expect(await prisma.courierShipmentOrderLink.count({ where: { storeId: s.storeId } })).toBe(0);
  });

  it('never matches an order of another store', async () => {
    const a = await store();
    const b = await store();
    await order(b.storeId, '#1042');
    const sh = await shipment(a, '1042');
    expect(await shipmentLinkService.autoMatch(a.storeId, sh.id)).toBe('NO_ORDER');
    expect(await shipmentLinkService.autoMatch(b.storeId, sh.id)).toBe('NOT_FOUND');
  });

  it('manual link and unlink are audited with actor and reason, reversible, and automation then leaves it alone', async () => {
    const s = await store();
    const o1 = await order(s.storeId, '#1');
    const o2 = await order(s.storeId, '#2');
    const sh = await shipment(s, '2');
    const actor = 'user-1';
    await shipmentLinkService.link(s.storeId, sh.id, o1.id, actor, 'Customer called, same parcel');
    await shipmentLinkService.link(s.storeId, sh.id, o2.id, actor, 'Corrected: wrong order');
    await shipmentLinkService.unlink(s.storeId, sh.id, actor, 'Parcel was not theirs');
    const current = await prisma.courierShipment.findUniqueOrThrow({ where: { id: sh.id } });
    expect(current.linkedOrderId).toBeNull();
    const rows = await shipmentLinkService.history(s.storeId, sh.id);
    expect(rows.map((r) => [r.action, r.method, r.actorUserId, r.reason])).toEqual([
      ['UNLINKED', 'MANUAL', actor, 'Parcel was not theirs'],
      ['LINKED', 'MANUAL', actor, 'Corrected: wrong order'],
      ['LINKED', 'MANUAL', actor, 'Customer called, same parcel'],
    ]);
    expect(rows[0]!.evidence).toMatchObject({ previousOrderId: o2.id });
    // The actor in this test is not a real user, so there is no name rather than a made-up one.
    expect(rows.map((r) => r.actorName)).toEqual([null, null, null]);
    // Reference "2" would auto-match #2, but a person unlinked it: automation must not undo that.
    expect(await shipmentLinkService.autoMatch(s.storeId, sh.id)).toBe('MANUAL_HISTORY');
    // Reversible: link again.
    await shipmentLinkService.link(s.storeId, sh.id, o2.id, actor, 'Confirmed after all');
    expect((await prisma.courierShipment.findUniqueOrThrow({ where: { id: sh.id } })).linkedOrderId).toBe(o2.id);
  });

  it('refuses links to another store, double links and unlinking an unlinked shipment', async () => {
    const a = await store();
    const b = await store();
    const foreign = await order(b.storeId, '#1');
    const mine = await order(a.storeId, '#2');
    const sh = await shipment(a, null);
    await expect(shipmentLinkService.link(a.storeId, sh.id, foreign.id, 'u', 'because')).rejects.toMatchObject({ statusCode: 404 });
    await expect(shipmentLinkService.unlink(a.storeId, sh.id, 'u', 'because')).rejects.toMatchObject({ statusCode: 409 });
    await shipmentLinkService.link(a.storeId, sh.id, mine.id, 'u', 'because');
    await expect(shipmentLinkService.link(a.storeId, sh.id, mine.id, 'u', 'because')).rejects.toMatchObject({ statusCode: 409 });
    await expect(shipmentLinkService.link(b.storeId, sh.id, foreign.id, 'u', 'because')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('one order can hold several shipments when a person links them', async () => {
    const s = await store();
    const o = await order(s.storeId, '#5');
    const [x, y] = [await shipment(s, null), await shipment(s, null)];
    await shipmentLinkService.link(s.storeId, x.id, o.id, 'u', 'split shipment 1');
    await shipmentLinkService.link(s.storeId, y.id, o.id, 'u', 'split shipment 2');
    expect(await prisma.courierShipment.count({ where: { storeId: s.storeId, linkedOrderId: o.id } })).toBe(2);
  });

  it('lists unmatched shipments with the reason they wait, and retries once the order arrives', async () => {
    const s = await store();
    const sh = await shipment(s, '77');
    expect((await shipmentLinkService.unmatched(s.storeId, 50)).items[0]).toMatchObject({ id: sh.id, waitingBecause: 'NO_ORDER' });
    // The count of everything waiting, not just this page.
    expect(await shipmentLinkService.unmatched(s.storeId, 50)).toMatchObject({ total: 1 });
    await order(s.storeId, '#77');
    expect(await shipmentLinkService.matchPending(s.storeId)).toMatchObject({ linked: 1 });
    expect((await shipmentLinkService.unmatched(s.storeId, 50)).items).toHaveLength(0);
    expect(await shipmentLinkService.unmatched(s.storeId, 50)).toMatchObject({ total: 0 });
  });

  it('names the person who linked a shipment when they are a real user', async () => {
    const s = await store();
    const o = await order(s.storeId, '#88');
    const sh = await shipment(s, '88');
    const user = await prisma.user.create({ data: { email: `link-${randomUUID()}@example.test`, name: 'Salma' } });
    try {
      await shipmentLinkService.link(s.storeId, sh.id, o.id, user.id, 'Same parcel as the order');
      const [row] = await shipmentLinkService.history(s.storeId, sh.id);
      expect(row).toMatchObject({ actorUserId: user.id, actorName: 'Salma' });
    } finally {
      await prisma.courierShipmentOrderLink.deleteMany({ where: { actorUserId: user.id } }).catch(() => undefined);
      await prisma.user.delete({ where: { id: user.id } }).catch(() => undefined);
    }
  });

  it("returns an order's shipments with its delivery outcome", async () => {
    const s = await store();
    const o = await order(s.storeId, '#31');
    const [a, b] = [await shipment(s, null), await shipment(s, null)];
    await prisma.courierShipment.update({ where: { id: a.id }, data: { kind: 'FORWARD', status: 'DELIVERED' } });
    await prisma.courierShipment.update({ where: { id: b.id }, data: { kind: 'FORWARD', status: 'IN_TRANSIT' } });
    await shipmentLinkService.link(s.storeId, a.id, o.id, 'u', 'split 1');
    await shipmentLinkService.link(s.storeId, b.id, o.id, 'u', 'split 2');
    const result = await shipmentLinkService.orderShipments(s.storeId, o.id);
    expect(result).toMatchObject({ outcome: 'PARTIALLY_DELIVERED', customerReturn: 'NONE' });
    expect(result.shipments).toHaveLength(2);
    await expect(shipmentLinkService.orderShipments(s.storeId, '00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ statusCode: 404 });
  });
});
