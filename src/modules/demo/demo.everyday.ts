import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import { DEMO_CITIES, demoPick, demoUnit, type DemoCourierOrder } from './demo.courier.js';

/**
 * What an ordinary store has around its orders: shipping the customer pays, a discount code, customers who come back, regions, and
 * purchases sent to the ad platform. All repeatable: the same store always tells the same story.
 */
const round = (n: number) => Math.round(n * 100) / 100;
const hash = (text: string) => [...text].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);

export const DEMO_DISCOUNT_CODE = 'WELCOME10';

/**
 * Four customers in five pay for shipping, about what a parcel costs, and one order in six uses a 10% code. The order, its one line,
 * its payments and the cash the courier collects all change together, so every page adds up to the same money. Before `addDemoVat`.
 */
export function addDemoShippingAndDiscounts(input: {
  orders: Prisma.OrderCreateManyInput[]; lines: Prisma.OrderLineItemCreateManyInput[]; gateways: Prisma.OrderPaymentGatewayCreateManyInput[]; courierOrders: DemoCourierOrder[]; shippingCharge: number;
}) {
  const lineOf = new Map(input.lines.map((line) => [line.orderId, line]));
  const courierOf = new Map(input.courierOrders.map((order) => [order.orderId, order]));
  const paymentsOf = new Map<string, Prisma.OrderPaymentGatewayCreateManyInput[]>();
  for (const gateway of input.gateways) paymentsOf.set(gateway.orderId, [...(paymentsOf.get(gateway.orderId) ?? []), gateway]);
  for (const order of input.orders) {
    const key = hash(order.shopifyOrderId);
    const line = lineOf.get(order.id!)!;
    const price = Number(order.currentTotalAmount);
    const discount = demoUnit(key, 21) < 1 / 6 ? round(price * 0.1) : 0;
    const shipping = demoUnit(key, 22) < 0.8 ? input.shippingCharge : 0;
    const total = round(price - discount + shipping);
    order.currentSubtotalAmount = round(price - discount);
    order.currentTotalDiscountsAmount = discount;
    order.currentShippingAmount = shipping;
    order.currentTotalAmount = total;
    if (discount > 0) {
      order.discountCodes = [DEMO_DISCOUNT_CODE];
      line.totalDiscount = discount;
      // Shopify sends this one with code discounts already taken off.
      line.discountedTotal = round(price - discount);
      line.discountedUnitPriceAfterAllDiscounts = round(price - discount);
      line.discountAllocations = [{ allocatedAmountSet: { shopMoney: { amount: discount.toFixed(2), currencyCode: order.currencyCode } } }];
    }
    let left = total;
    const payments = paymentsOf.get(order.id!) ?? [];
    for (const [n, payment] of payments.entries()) {
      const amount = n === payments.length - 1 ? round(left) : Number(payment.amount);
      payment.amount = amount;
      left -= amount;
    }
    const parcel = courierOf.get(order.id!);
    if (parcel) parcel.price = total;
  }
}

/** Share of orders placed by somebody who bought before. */
const RETURNING_SHARE = 0.24;

/**
 * Gives every demo order a customer: a store-scoped key, never a name or contact. In order of purchase, so a customer's first order has
 * index 1 and later ones count up. About three orders in four are somebody's first; the rest come from earlier customers, mostly recent ones.
 */
export function demoCustomers(orders: Array<{ id: string; processedAt: Date | null }>) {
  const ordered = [...orders].sort((a, b) => (a.processedAt?.getTime() ?? 0) - (b.processedAt?.getTime() ?? 0) || a.id.localeCompare(b.id));
  const counts: number[] = [];
  return ordered.map(({ id }, position) => {
    const back = counts.length > 0 && demoUnit(position, 31) < RETURNING_SHARE;
    const customer = back ? Math.floor(counts.length * Math.sqrt(demoUnit(position, 32))) : counts.push(0) - 1;
    counts[customer] = counts[customer]! + 1;
    return { orderId: id, customerKey: `demo-customer-${String(customer).padStart(4, '0')}`, customerOrderIndex: counts[customer]! };
  });
}

/** Customers and regions for every order in the demo database, whichever story made it. After the courier: an order's region is where its parcel went. */
export async function seedDemoCustomersAndRegions(client: PrismaClient, storeId: string, parcelId: (orderId: string) => string) {
  const orders = await client.order.findMany({ where: { storeId }, select: { id: true, processedAt: true } });
  const parcels = new Map((await client.courierShipment.findMany({ where: { storeId, kind: 'FORWARD' }, select: { linkedOrderId: true, destinationCity: true } })).map((s) => [s.linkedOrderId, s.destinationCity]));
  // A parcel that still waits for its order goes to the city of that order too, or no order could be suggested for it.
  for (const s of await client.courierShipment.findMany({ where: { storeId, kind: 'FORWARD', linkedOrderId: null }, select: { id: true, destinationCity: true } })) {
    const order = orders.find((o) => parcelId(o.id) === s.id);
    if (order) parcels.set(order.id, s.destinationCity);
  }
  const rows = demoCustomers(orders);
  const regions = orders.map(({ id }): Prisma.OrderRegionCreateManyInput => {
    const place = DEMO_CITIES.find((c) => c.city === parcels.get(id)) ?? demoPick(DEMO_CITIES, demoUnit(hash(id), 1));
    return { storeId, orderId: id, status: 'MATCHED', method: 'CITY', countryCode: 'EG', regionKey: place.regionKey, rawCity: place.city };
  });
  for (let i = 0; i < rows.length; i += 200) {
    const values = rows.slice(i, i + 200).map((r) => Prisma.sql`(${r.orderId}::uuid, ${r.customerKey}, ${r.customerOrderIndex}::int)`);
    await client.$executeRaw(Prisma.sql`UPDATE "Order" o SET "customerKey" = v.key, "customerOrderIndex" = v.n, "customerJourneyReady" = TRUE FROM (VALUES ${Prisma.join(values)}) AS v(id, key, n) WHERE o.id = v.id`);
    await client.orderRegion.createMany({ data: regions.slice(i, i + 200) });
  }
}

/** Days of purchases and store events sent to TikTok. */
const SENT_DAYS = 60;

/**
 * Purchases sent to TikTok, as the live sender records them: most arrive, a few are refused, one buyer in thirty did not agree to share,
 * and the newest is still on its way. Nothing is sent: the demo database has no sender, and the destination holds no credential.
 */
export async function seedDemoEventDelivery(client: PrismaClient, input: { storeId: string; currencyCode: string; now: Date; id: (key: string) => string }) {
  const { storeId, currencyCode, now, id } = input;
  const destination = { id: id('event-destination'), storeId, provider: 'TIKTOK' as const };
  await client.conversionDestination.create({ data: { ...destination, externalId: 'demo-tiktok-pixel', displayName: 'Demo TikTok pixel', status: 'ACTIVE', configJson: { deliveryMode: 'LIVE' } } });
  const orders = await client.order.findMany({ where: { storeId, processedAt: { gte: new Date(now.getTime() - SENT_DAYS * 86_400_000) } }, orderBy: { processedAt: 'desc' }, select: { id: true, shopifyOrderId: true, processedAt: true, currentTotalAmount: true } });
  const base = (key: string, eventName: string, eventAt: Date) => ({ id: id(`event-delivery:${key}`), storeId, destinationId: destination.id, provider: destination.provider, eventKey: `demo:${key}`, eventName, eventAt, createdAt: eventAt });
  const arrived = (n: number, eventAt: Date) => ({
    status: 'DELIVERED' as const, attempts: 1, deliveredAt: new Date(Math.min(now.getTime(), eventAt.getTime() + 60_000)),
    matchCoverage: { clickId: demoUnit(n, 42) < 0.62, browserId: demoUnit(n, 43) < 0.9, email: demoUnit(n, 44) < 0.7, phone: demoUnit(n, 45) < 0.84, externalId: true, userAgent: true, ip: true },
  });
  const rows: Prisma.ConversionDeliveryCreateManyInput[] = orders.map((order, n) => {
    const eventAt = order.processedAt!;
    const luck = demoUnit(hash(order.shopifyOrderId), 41);
    const state =
      n === 0 ? { status: 'PENDING' as const }
      : luck < 0.02 ? { status: 'DEAD' as const, attempts: 5, reasonCode: 'PROVIDER_REJECTED' }
      : luck < 0.05 ? { status: 'SKIPPED' as const, reasonCode: 'CONSENT_BLOCKED' }
      : arrived(n, eventAt);
    return { ...base(order.shopifyOrderId, 'PURCHASE', eventAt), sourceOrderId: order.id, shopifyOrderId: order.shopifyOrderId, value: order.currentTotalAmount, currencyCode, ...state };
  });
  for (let day = 1; day <= SENT_DAYS; day++)
    for (const [e, [eventName, perDay]] of ([['PRODUCT_VIEW', 6], ['ADD_TO_CART', 3], ['BEGIN_CHECKOUT', 2]] as const).entries())
      for (let n = 0; n < perDay; n++) {
        const eventAt = new Date(now.getTime() - day * 86_400_000 + (e * 10 + n) * 60_000);
        rows.push({ ...base(`${eventName}:${day}:${n}`, eventName, eventAt), ...arrived(day * 100 + e * 10 + n, eventAt) });
      }
  for (let i = 0; i < rows.length; i += 1000) await client.conversionDelivery.createMany({ data: rows.slice(i, i + 1000) });
}
