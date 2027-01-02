import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { ShopifyOrderRepository } from '../../../src/modules/shopify/order/shopify-order.repository.js';
import { ShopifyOrderService } from '../../../src/modules/shopify/order/shopify-order.service.js';
import { shipmentLinkService } from '../../../src/modules/shipments/shipment-link.service.js';
import { shipmentSuggestionService } from '../../../src/modules/shipments/shipment-suggestion.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const DAY = 86_400_000;
const now = Date.now();
const ago = (days: number) => new Date(now - days * DAY);

async function store() {
  const unique = randomUUID();
  const s = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Parcel test', myshopifyDomain: `parcel-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(s.id);
  const connection = await prisma.courierConnection.create({ data: { storeId: s.id, provider: 'BOSTA', credentialCiphertext: 'x' } });
  return { storeId: s.id, connectionId: connection.id };
}
type S = Awaited<ReturnType<typeof store>>;
const gid = () => `gid://shopify/Order/${Math.floor(Math.random() * 1e12)}`;
async function order(s: S, name: string, over: { total?: number; region?: string; numbers?: string[]; at?: Date; shopifyOrderId?: string } = {}) {
  const at = over.at ?? ago(3);
  const o = await prisma.order.create({ data: { storeId: s.storeId, shopifyOrderId: over.shopifyOrderId ?? gid(), name, shopifyCreatedAt: at, processedAt: at, currencyCode: 'EGP', currentTotalAmount: over.total ?? 570 } });
  if (over.region) await prisma.orderRegion.create({ data: { storeId: s.storeId, orderId: o.id, status: 'MATCHED', method: 'CITY', countryCode: 'EG', regionKey: over.region } });
  if (over.numbers) await prisma.orderTracking.create({ data: { storeId: s.storeId, orderId: o.id, numbers: over.numbers } });
  return o;
}
const parcel = (s: S, over: Record<string, unknown> = {}) =>
  prisma.courierShipment.create({ data: { storeId: s.storeId, courierConnectionId: s.connectionId, provider: 'BOSTA', providerShipmentId: randomUUID(), kind: 'FORWARD', status: 'IN_TRANSIT', codAmount: 570, currencyCode: 'EGP', destinationCity: 'Cairo', providerCreatedAt: ago(2), ...over } });
const linked = async (id: string) => (await prisma.courierShipment.findUniqueOrThrow({ where: { id } })).linkedOrderId;
const listed = async (s: S, id: string) => (await shipmentLinkService.unmatched(s.storeId, 50)).items.find((i) => i.id === id)!;

const bag = (amount: string) => ({ shopMoney: { amount, currencyCode: 'EGP' }, presentmentMoney: { amount, currencyCode: 'EGP' } });
const shopifyOrder = (id: string, name: string, fulfillments?: unknown) => ({
  id, name, createdAt: ago(3).toISOString(), test: false, currencyCode: 'EGP', discountCodes: [], refunds: [],
  currentSubtotalPriceSet: bag('570'), currentShippingPriceSet: bag('0'), currentTotalDiscountsSet: bag('0'), currentTotalTaxSet: bag('0'), currentTotalPriceSet: bag('570'),
  lineItems: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }, ...(fulfillments === undefined ? {} : { fulfillments }),
});
const shopify = (answer: (query: string) => unknown) => {
  const request = vi.fn(async ({ query }: { query: string }) => answer(query));
  return { request, service: new ShopifyOrderService(new ShopifyOrderRepository(), { requestAdminGraphql: request } as never, {} as never) };
};
const context = (s: S) => ({ storeId: s.storeId, shop: 'x.myshopify.com', accessToken: 't', connectionId: 'c', apiVersion: '2026-07' }) as never;

async function purge(storeId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
    await tx.courierShipmentOrderLink.deleteMany({ where: { storeId } });
    await tx.courierShipment.deleteMany({ where: { storeId } });
    await tx.courierConnection.deleteMany({ where: { storeId } });
    await tx.orderRegion.deleteMany({ where: { storeId } });
    await tx.order.deleteMany({ where: { storeId } });
    await tx.storeFeatureFlag.deleteMany({ where: { storeId } });
    await tx.store.delete({ where: { id: storeId } });
  });
}
afterEach(async () => {
  for (const id of storeIds.splice(0)) await purge(id);
});

describeDatabase('a parcel finds its order by tracking number', () => {
  it('links a parcel without a reference, with the number as evidence', async () => {
    const s = await store();
    const o = await order(s, '#1042', { numbers: ['71234567'] });
    const p = await parcel(s, { trackingNumber: '71234567' });
    expect(await shipmentLinkService.autoMatch(s.storeId, p.id)).toBe('LINK');
    expect(await linked(p.id)).toBe(o.id);
    expect((await shipmentLinkService.history(s.storeId, p.id))[0]).toMatchObject({ method: 'AUTO_EXACT', evidence: { trackingNumber: '71234567', matchedOn: 'trackingNumber' } });
  });

  it('never reads the number of another store, and can be switched off for a store', async () => {
    const [a, b] = [await store(), await store()];
    await order(b, '#1', { numbers: ['71234567'] });
    const p = await parcel(a, { trackingNumber: '71234567' });
    expect(await shipmentLinkService.autoMatch(a.storeId, p.id)).toBe('NO_REFERENCE');
    await order(a, '#1', { numbers: ['71234567'] });
    await prisma.storeFeatureFlag.create({ data: { storeId: a.storeId, key: 'tracking-number-match', enabled: false } });
    expect(await shipmentLinkService.autoMatch(a.storeId, p.id)).toBe('NO_REFERENCE');
  });

  it('links nothing when the number and the reference disagree, or the order is younger than the parcel', async () => {
    const s = await store();
    await order(s, '#1', { numbers: ['71234567'] });
    await order(s, '#2');
    const p = await parcel(s, { trackingNumber: '71234567', merchantReference: '#2' });
    expect(await shipmentLinkService.autoMatch(s.storeId, p.id)).toBe('CONFLICT');
    const old = await parcel(s, { merchantReference: '#1', providerCreatedAt: new Date('2023-12-12T00:00:00Z') });
    expect(await shipmentLinkService.autoMatch(s.storeId, old.id)).toBe('PARCEL_OLDER_THAN_ORDER');
  });

  it('links the waiting parcel at once when Shopify saves the order with its number, and keeps the number out of the raw copy', async () => {
    const s = await store();
    const p = await parcel(s, { trackingNumber: '71234567' });
    const id = gid();
    const { service } = shopify(() => ({ order: shopifyOrder(id, '#1042', [{ status: 'SUCCESS', trackingInfo: [{ number: ' 7123 4567' }, { number: null }] }]) }));
    await service.reconcileOrder(context(s), id);
    const saved = await prisma.order.findFirstOrThrow({ where: { storeId: s.storeId }, include: { tracking: true } });
    expect(saved.tracking!.numbers).toEqual(['71234567']);
    expect(saved.rawJson).not.toHaveProperty('fulfillments');
    expect(await linked(p.id)).toBe(saved.id);
    // A later read without the field changes nothing; a cancelled fulfilment takes its number away.
    await shopify(() => ({ order: shopifyOrder(id, '#1042') })).service.reconcileOrder(context(s), id);
    expect((await prisma.orderTracking.findUniqueOrThrow({ where: { orderId: saved.id } })).numbers).toEqual(['71234567']);
    await shopify(() => ({ order: shopifyOrder(id, '#1042', [{ status: 'CANCELLED', trackingInfo: [{ number: '71234567' }] }]) })).service.reconcileOrder(context(s), id);
    expect((await prisma.orderTracking.findUniqueOrThrow({ where: { orderId: saved.id } })).numbers).toEqual([]);
  });

  it('links a parcel whose reference came before its order, as soon as the order is saved', async () => {
    const s = await store();
    const p = await parcel(s, { merchantReference: '1042' });
    const id = gid();
    await shopify(() => ({ order: shopifyOrder(id, '#1042', []) })).service.reconcileOrder(context(s), id);
    expect(await linked(p.id)).not.toBeNull();
  });

  it('reads the numbers of orders synced earlier, once, and then only the last month', async () => {
    const s = await store();
    const [first, second] = [gid(), gid()];
    const o = await order(s, '#1', { shopifyOrderId: first, at: ago(90) });
    await order(s, '#2', { shopifyOrderId: second, at: ago(80) });
    const p = await parcel(s, { trackingNumber: '71234567', providerCreatedAt: ago(89) });
    const asked: string[] = [];
    const request = vi.fn(async ({ query, variables }: { query: string; variables: { query: string } }) => {
      if (!query.includes('OrderTracking(')) return { orders: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } };
      asked.push(variables.query);
      return { orders: { nodes: [{ id: first, createdAt: ago(90).toISOString(), fulfillments: [{ status: 'SUCCESS', trackingInfo: [{ number: '71234567' }] }] }], pageInfo: { hasNextPage: false, endCursor: null } } };
    });
    const service = new ShopifyOrderService(new ShopifyOrderRepository(), { requestAdminGraphql: request } as never, {} as never);
    const changedBefore = (await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).updatedAt;
    await service.reconcileUpdatedOrders(context(s), ago(1));
    expect(await linked(p.id)).toBe(o.id);
    // Reading a number does not mark the order as changed.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).updatedAt).toEqual(changedBefore);
    // Nothing waits any more, so nothing is asked.
    await service.reconcileUpdatedOrders(context(s), ago(1));
    expect(asked).toHaveLength(1);
    // Another parcel waits: every order of its time was read, also the one Shopify did not return, so only the last month is asked.
    await parcel(s, { trackingNumber: '79999999', providerCreatedAt: ago(70) });
    await service.reconcileUpdatedOrders(context(s), ago(1));
    const from = new Date(/'(.+)'/.exec(asked[1]!)![1]!).getTime();
    expect(Math.round((Date.now() - from) / DAY)).toBe(30);
  });

  it('keeps the sync going when Shopify refuses the numbers', async () => {
    const s = await store();
    await parcel(s, { trackingNumber: '71234567' });
    const { service } = shopify((query) => { if (query.includes('OrderTracking(')) throw new Error('Access denied'); return { orders: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } }; });
    await expect(service.reconcileUpdatedOrders(context(s), ago(1))).resolves.toMatchObject({ ordersScanned: 0 });
  });

  it('finds waiting parcels by number in the daily pass', async () => {
    const s = await store();
    const p = await parcel(s, { trackingNumber: '71234567' });
    await parcel(s, { trackingNumber: '70000000' });
    await order(s, '#1', { numbers: ['71234567'] });
    expect(await shipmentLinkService.matchPending(s.storeId)).toEqual({ checked: 1, linked: 1 });
    expect(await linked(p.id)).not.toBeNull();
  });
});

describeDatabase('a suggested order waits for a person', () => {
  it('is offered with its reasons and links nothing by itself', async () => {
    const s = await store();
    const o = await order(s, '#1042', { region: 'EG-C' });
    await order(s, '#1043', { region: 'EG-ALX' });
    await order(s, '#1044', { region: 'EG-C', total: 800 });
    const p = await parcel(s);
    expect(await shipmentLinkService.autoMatch(s.storeId, p.id)).toBe('NO_REFERENCE');
    await shipmentLinkService.matchPending(s.storeId);
    expect(await linked(p.id)).toBeNull();
    expect((await listed(s, p.id)).suggestions).toEqual([{ orderId: o.id, orderName: '#1042', orderedAt: o.shopifyCreatedAt, strength: 'LIKELY', reasons: ['SAME_CASH', 'SAME_REGION', 'CLOSE_DATE'] }]);
  });

  it('never crosses stores', async () => {
    const [a, b] = [await store(), await store()];
    const foreign = await order(b, '#1042', { region: 'EG-C' });
    const p = await parcel(a);
    expect((await listed(a, p.id)).suggestions).toEqual([]);
    expect(await shipmentSuggestionService.confirm(a.storeId, [{ shipmentId: p.id, orderId: foreign.id }], 'u')).toMatchObject([{ result: 'CHANGED' }]);
    expect(await linked(p.id)).toBeNull();
  });

  it('two parcels that fit one order are both only possible', async () => {
    const s = await store();
    await order(s, '#1042', { region: 'EG-C' });
    const [p, q] = [await parcel(s), await parcel(s)];
    for (const x of [p, q]) expect((await listed(s, x.id)).suggestions.map((i) => i.strength)).toEqual(['POSSIBLE']);
  });

  it('a confirmed one becomes a link by hand with its reasons; a stale answer changes nothing', async () => {
    const s = await store();
    const o = await order(s, '#1042', { region: 'EG-C' });
    const p = await parcel(s, { orderMentions: ['1042'] });
    const choice = { shipmentId: p.id, orderId: o.id };
    expect(await shipmentSuggestionService.confirm(s.storeId, [choice], 'user-1')).toEqual([{ ...choice, result: 'LINKED' }]);
    expect(await linked(p.id)).toBe(o.id);
    expect((await shipmentLinkService.history(s.storeId, p.id))[0]).toMatchObject({ action: 'LINKED', method: 'MANUAL', actorUserId: 'user-1', evidence: { suggestion: 'LIKELY', reasons: expect.arrayContaining(['ORDER_NUMBER_IN_NOTE']) } });
    expect(await shipmentSuggestionService.confirm(s.storeId, [choice], 'user-1')).toEqual([{ ...choice, result: 'CHANGED' }]);
    // Unlinked again: that order is not offered a second time.
    await shipmentLinkService.unlink(s.storeId, p.id, 'user-1', 'Wrong order');
    expect((await listed(s, p.id)).suggestions).toEqual([]);
  });

  it('a refused one is not offered or matched again, and another exact match still links', async () => {
    const s = await store();
    const wrong = await order(s, '#1042', { region: 'EG-C' });
    const p = await parcel(s, { trackingNumber: '71234567' });
    expect(await shipmentSuggestionService.refuse(s.storeId, [{ shipmentId: p.id, orderId: wrong.id }], 'user-1')).toMatchObject([{ result: 'REFUSED' }]);
    expect((await listed(s, p.id)).suggestions).toEqual([]);
    await prisma.orderTracking.create({ data: { storeId: s.storeId, orderId: wrong.id, numbers: ['71234567'] } });
    expect(await shipmentLinkService.autoMatch(s.storeId, p.id)).toBe('REJECTED');
    await prisma.orderTracking.update({ where: { orderId: wrong.id }, data: { numbers: [] } });
    const right = await order(s, '#1050', { numbers: ['71234567'] });
    expect(await shipmentLinkService.matchPending(s.storeId)).toMatchObject({ linked: 1 });
    expect(await linked(p.id)).toBe(right.id);
  });
});
