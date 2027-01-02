import { setImmediate } from 'node:timers/promises';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';

export type DemoScenario = 'no-courier' | 'courier';
export const DEMO_SCENARIOS: readonly DemoScenario[] = ['no-courier', 'courier'];

/** An order the simulated store sold, as the courier simulation needs to know it. */
export type DemoCourierOrder = {
  orderId: string;
  name: string;
  processedAt: Date;
  price: number;
  /** Position of the product in the demo catalog. Product 2 comes back far more often than the rest, on purpose. */
  productIndex: number;
  cod: boolean;
  sequence: number;
};

type Status = 'CREATED' | 'IN_TRANSIT' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'DELIVERY_FAILED' | 'EXCEPTION' | 'RETURN_IN_PROGRESS' | 'RETURNED';
type Pathway = 'DELIVERED' | 'REFUSED' | 'CUSTOMER_RETURN';

const HOUR = 3_600_000;
const FINAL: ReadonlySet<Status> = new Set(['DELIVERED', 'DELIVERY_FAILED', 'RETURNED']);
/** Where parcels go. Upper Egypt takes longer, costs more and fails more often. */
export const DEMO_CITIES = [
  { city: 'Cairo', regionKey: 'EG-C', zone: 'Nasr City', share: 0.34, feeFactor: 1, extraRefusal: 0 },
  { city: 'Giza', regionKey: 'EG-GZ', zone: 'Dokki', share: 0.2, feeFactor: 1, extraRefusal: 0 },
  { city: 'Alexandria', regionKey: 'EG-ALX', zone: 'Smouha', share: 0.18, feeFactor: 1.15, extraRefusal: 0.02 },
  { city: 'Mansoura', regionKey: 'EG-DK', zone: 'Downtown', share: 0.12, feeFactor: 1.2, extraRefusal: 0.03 },
  { city: 'Assiut', regionKey: 'EG-AST', zone: 'Downtown', share: 0.16, feeFactor: 1.5, extraRefusal: 0.16 },
] as const;

/** Repeatable "random" number in [0, 1) for one order and purpose, so the same store always tells the same story. */
export function demoUnit(sequence: number, salt: number): number {
  let x = (Math.imul(sequence + 1, 2654435761) ^ Math.imul(salt + 7, 40503)) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 2246822519) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 3266489917) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

export function demoPick<T extends { share: number }>(items: readonly T[], value: number): T {
  let total = 0;
  for (const item of items) {
    total += item.share;
    if (value < total) return item;
  }
  return items[items.length - 1]!;
}

const round = (n: number) => Math.round(n * 100) / 100;

/** Share of parcels a customer refuses or cannot be reached for. Product 2 is the problem product of the story. */
export function refusalRate(productIndex: number, extra: number, cod: boolean): number {
  const base = productIndex === 1 ? 0.24 : 0.05;
  return Math.min(0.6, base + extra + (cod ? 0.02 : 0));
}

type Step = { status: Status; afterHours: number };

function timeline(pathway: Pathway, jitter: number): { forward: Step[]; back: Step[]; kind: 'RETURN_TO_SENDER' | 'CUSTOMER_RETURN' | null } {
  const toDoor: Step[] = [
    { status: 'CREATED', afterHours: 0 },
    { status: 'IN_TRANSIT', afterHours: 26 },
    { status: 'OUT_FOR_DELIVERY', afterHours: 50 + jitter },
  ];
  if (pathway === 'REFUSED') {
    return {
      forward: [...toDoor, { status: 'DELIVERY_FAILED', afterHours: 56 + jitter }],
      back: [
        { status: 'RETURN_IN_PROGRESS', afterHours: 80 + jitter },
        { status: 'RETURNED', afterHours: 128 + jitter },
      ],
      kind: 'RETURN_TO_SENDER',
    };
  }
  const delivered = [...toDoor, { status: 'DELIVERED' as const, afterHours: 54 + jitter }];
  if (pathway === 'CUSTOMER_RETURN') {
    return {
      forward: delivered,
      back: [
        { status: 'CREATED', afterHours: 54 + jitter + 96 },
        { status: 'IN_TRANSIT', afterHours: 54 + jitter + 120 },
        { status: 'RETURNED', afterHours: 54 + jitter + 168 },
      ],
      kind: 'CUSTOMER_RETURN',
    };
  }
  return { forward: delivered, back: [], kind: null };
}

/** Days ago Bosta was connected. */
const DEMO_COURIER_CONNECTED_DAYS = 54;

/**
 * Three parcels that went wrong, one of each kind, for the lost and stuck list: one lost and one with no news for almost two weeks, both
 * with cash to collect, and one damaged that was paid by card. The last word of the courier is all that says so, as with a real one.
 */
const TROUBLE = [
  { key: 'stuck', minDays: 14, cod: true, steps: [{ status: 'CREATED', afterHours: 0 }, { status: 'IN_TRANSIT', afterHours: 26 }], label: null },
  { key: 'lost', minDays: 10, cod: true, steps: [{ status: 'CREATED', afterHours: 0 }, { status: 'IN_TRANSIT', afterHours: 26 }, { status: 'EXCEPTION', afterHours: 98 }], label: 'Lost' },
  { key: 'damaged', minDays: 6, cod: false, steps: [{ status: 'CREATED', afterHours: 0 }, { status: 'IN_TRANSIT', afterHours: 26 }, { status: 'EXCEPTION', afterHours: 72 }], label: 'Damaged' },
] as const satisfies ReadonlyArray<{ key: string; minDays: number; cod: boolean; steps: Step[]; label: string | null }>;

/**
 * Parcels typed by hand at the courier, so no order number came with them: the matching screen has something to confirm. The first has the
 * order number in its note, the second not even a city, the rest the cash, the city and the day. All are still on their way,
 * so no sale of the demo is counted or lost because of them.
 */
const DEMO_WAITING = 4;
/** One delivered parcel of about six weeks ago came without its cash amount, so a longer period has a day that is only partly known. */
const NO_AMOUNT_DAYS = { from: 40, to: 50 };
/** One parcel in nine has no reference either, and was linked by the tracking number on the Shopify order. */
const TRACKED_ONLY = 9;

function waitingOrders(orders: DemoCourierOrder[], troubled: ReadonlyMap<string, unknown>, now: Date) {
  const onTheWay = [...orders]
    .filter((o) => o.cod && !troubled.has(o.orderId) && now.getTime() - o.processedAt.getTime() < 48 * HOUR && o.processedAt <= now)
    .sort((a, b) => b.processedAt.getTime() - a.processedAt.getTime());
  return new Map(onTheWay.slice(0, DEMO_WAITING).map((order, position) => [order.orderId, position]));
}

/** Orders of the product that sells every day without an ad, so one parcel less changes no story of the demo. */
function troubledOrders(orders: DemoCourierOrder[], now: Date) {
  const taken = new Map<string, (typeof TROUBLE)[number]>();
  const newestFirst = [...orders].sort((a, b) => b.processedAt.getTime() - a.processedAt.getTime());
  for (const trouble of TROUBLE) {
    const fits = (order: DemoCourierOrder) => !taken.has(order.orderId) && order.cod === trouble.cod && now.getTime() - order.processedAt.getTime() >= trouble.minDays * 24 * HOUR;
    const order = newestFirst.find((o) => o.productIndex === 3 && fits(o)) ?? newestFirst.find(fits);
    if (order) taken.set(order.orderId, trouble);
  }
  return taken;
}

/**
 * Seeds a Bosta connection and one linked shipment for every simulated order, with the outcomes, fees, cash on delivery and
 * return legs a store with a courier would have. Product 2 is refused far more than the others and Assiut costs more and fails
 * more, so the delivery rules have something real to find. Nothing here is a fixture of a result: only parcels, events and fees.
 */
export async function seedDemoCourier(
  client: PrismaClient,
  store: { id: string; currencyCode: string },
  orders: DemoCourierOrder[],
  now: Date,
  start: Date,
  id: (key: string) => string,
  flatFee: number,
) {
  // Connected while the store was already selling: the parcels before that day came in with the import of past shipments.
  const connectedAt = new Date(Math.max(start.getTime(), now.getTime() - DEMO_COURIER_CONNECTED_DAYS * 24 * HOUR));
  const connection = await client.courierConnection.create({
    data: {
      id: id('courier'),
      storeId: store.id,
      provider: 'BOSTA',
      status: 'ACTIVE',
      credentialCiphertext: 'DEMO_NO_CREDENTIALS',
      externalAccountId: 'demo-bosta-account',
      lastSyncedAt: now,
      lastSyncStatus: 'SUCCEEDED',
      createdAt: connectedAt,
      // Bosta's VAT is added on top of its fees, and it takes the cash collection fee separately.
      feeVat: 'ON_TOP',
      feeVatPercent: 14,
      codFeeIncluded: false,
    },
  });
  const shipments: Prisma.CourierShipmentCreateManyInput[] = [];
  const events: Prisma.CourierShipmentEventCreateManyInput[] = [];
  const links: Prisma.CourierShipmentOrderLinkCreateManyInput[] = [];
  const inspections: Prisma.ReturnInspectionCreateManyInput[] = [];

  const troubled = troubledOrders(orders, now);
  const waiting = waitingOrders(orders, troubled, now);
  const tracking: Prisma.OrderTrackingCreateManyInput[] = [];
  let withoutAmount: string | null = null;
  for (const order of orders) {
    const trouble = troubled.get(order.orderId);
    const place = demoPick(DEMO_CITIES, demoUnit(order.sequence, 1));
    const refused = demoUnit(order.sequence, 2) < refusalRate(order.productIndex, place.extraRefusal, order.cod);
    const customerReturn = !refused && demoUnit(order.sequence, 3) < 0.03;
    const pathway: Pathway = refused ? 'REFUSED' : customerReturn ? 'CUSTOMER_RETURN' : 'DELIVERED';
    const jitter = Math.round(demoUnit(order.sequence, 4) * 40) + (place.feeFactor > 1.4 ? 24 : 0);
    const plan: ReturnType<typeof timeline> = trouble ? { forward: [...trouble.steps], back: [], kind: null } : timeline(pathway, jitter);
    const fee = round(flatFee * place.feeFactor);
    const codFee = order.cod ? round(Math.max(0.5, order.price * 0.01)) : 0;
    const at = (step: Step) => new Date(order.processedAt.getTime() + step.afterHours * HOUR);
    const seen = (steps: Step[]) => steps.filter((step) => at(step) <= now);

    const addLeg = (leg: 'forward' | 'back', kind: 'FORWARD' | 'RETURN_TO_SENDER' | 'CUSTOMER_RETURN', steps: Step[]) => {
      const happened = seen(steps);
      if (happened.length === 0) return null;
      const last = happened.at(-1)!;
      const shipmentId = id(`shipment:${order.orderId}:${leg}`);
      const trackingNumber = `${8_000_000 + order.sequence * 3 + (leg === 'forward' ? 0 : 1)}`;
      const position = waiting.get(order.orderId);
      const waits = position !== undefined;
      const age = (now.getTime() - at(last).getTime()) / (24 * HOUR);
      if (withoutAmount === null && order.cod && last.status === 'DELIVERED' && age >= NO_AMOUNT_DAYS.from && age <= NO_AMOUNT_DAYS.to) withoutAmount = shipmentId;
      const number = order.name.replace(/^#/, '');
      const trackedOnly = !waits && leg === 'forward' && order.sequence % TRACKED_ONLY === 0;
      if (leg === 'forward') tracking.push({ storeId: store.id, orderId: order.orderId, numbers: waits ? [] : [trackingNumber], readAt: now });
      shipments.push({
        id: shipmentId,
        storeId: store.id,
        courierConnectionId: connection.id,
        provider: 'BOSTA',
        providerShipmentId: `demo-bosta-${order.sequence}-${leg}`,
        trackingNumber,
        merchantReference: waits || trackedOnly ? null : order.name,
        packageItems: 1,
        orderMentions: position === 0 ? [number] : [],
        kind,
        rawType: kind === 'FORWARD' ? 'SEND' : kind === 'RETURN_TO_SENDER' ? 'RTO' : 'CRP',
        status: last.status,
        rawState: last.status,
        rawStatusLabel: trouble ? (trouble.label ?? 'In transit') : null,
        statusOccurredAt: at(last),
        codAmount: kind === 'FORWARD' && order.cod && shipmentId !== withoutAmount ? order.price : null,
        currencyCode: store.currencyCode,
        shippingFeeAmount: fee,
        codFeeAmount: kind === 'FORWARD' ? codFee : 0,
        feeFinal: FINAL.has(last.status),
        feeCheckedAt: FINAL.has(last.status) ? at(last) : null,
        deliveryAttempts: happened.filter((step) => step.status === 'OUT_FOR_DELIVERY').length,
        destinationCity: position === 1 ? null : place.city,
        destinationZone: place.zone,
        providerCreatedAt: order.processedAt,
        providerUpdatedAt: at(last),
        linkedOrderId: waits ? null : order.orderId,
        lastSeenAt: now,
      });
      for (const step of happened)
        events.push({
          storeId: store.id,
          shipmentId,
          occurredAt: at(step),
          rawType: kind,
          rawState: (step.status === 'EXCEPTION' && trouble?.label) || step.status,
          status: step.status,
          source: 'WEBHOOK',
          evidence: {},
        });
      if (leg === 'forward' && !waits)
        links.push({
          storeId: store.id,
          shipmentId,
          orderId: order.orderId,
          action: 'LINKED',
          method: 'AUTO_EXACT',
          evidence: trackedOnly ? { trackingNumber, matchedOn: 'trackingNumber' } : { reference: number, trackingNumber, matchedOn: 'trackingNumber' },
          createdAt: order.processedAt,
        });
      return last.status;
    };

    const forwardStatus = addLeg('forward', 'FORWARD', plan.forward);
    if (plan.kind && forwardStatus && (forwardStatus === 'DELIVERED' || forwardStatus === 'DELIVERY_FAILED')) {
      const backStatus = addLeg('back', plan.kind, plan.back);
      // Goods that came back are inspected a few days later; most are fit to resell.
      if (backStatus === 'RETURNED' && demoUnit(order.sequence, 5) < 0.8)
        inspections.push({ storeId: store.id, orderId: order.orderId, condition: demoUnit(order.sequence, 6) < 0.85 ? 'RECOVERABLE' : 'LOST' });
    }
  }

  async function batches<T>(rows: T[], write: (data: T[]) => Promise<unknown>) {
    for (let i = 0; i < rows.length; i += 1000) {
      await write(rows.slice(i, i + 1000));
      await setImmediate();
    }
  }
  await batches(shipments, (data) => client.courierShipment.createMany({ data }));
  const imported = shipments.filter((s) => new Date(s.providerCreatedAt!) < connectedAt).length;
  const importedAt = new Date(connectedAt.getTime() + 4 * 60_000).toISOString();
  await client.courierConnection.update({
    where: { id: connection.id },
    data: { settings: { historyImport: { kind: 'HISTORY', status: 'COMPLETED', from: start.toISOString(), to: connectedAt.toISOString(), nextPage: 0, imported, skipped: 0, pages: Math.ceil(imported / 50), startedAt: connectedAt.toISOString(), updatedAt: importedAt, completedAt: importedAt, failures: 0 } } },
  });
  await batches(tracking, (data) => client.orderTracking.createMany({ data }));
  await batches(events, (data) => client.courierShipmentEvent.createMany({ data }));
  await batches(links, (data) => client.courierShipmentOrderLink.createMany({ data }));
  await batches(inspections, (data) => client.returnInspection.createMany({ data }));
}
