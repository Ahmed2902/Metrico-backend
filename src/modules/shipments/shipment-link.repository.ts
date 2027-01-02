import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { orderLookupForms, shipmentReferenceForms } from './shipment-matching.js';

/** When the customer ordered: an order brought over from another system has a later creation date in Shopify. */
export const placedAt = (order: { shopifyCreatedAt: Date; processedAt: Date | null }) => (order.processedAt && order.processedAt < order.shopifyCreatedAt ? order.processedAt : order.shopifyCreatedAt);

/** A link or unlink a person made. A refused suggestion is not one: an exact match with another order may still link. */
const BY_HAND = { method: 'MANUAL' as const, action: { in: ['LINKED' as const, 'UNLINKED' as const] } };

const shipmentSelect = {
  id: true,
  storeId: true,
  providerShipmentId: true,
  trackingNumber: true,
  merchantReference: true,
  kind: true,
  status: true,
  statusOccurredAt: true,
  linkedOrderId: true,
  successorShipmentId: true,
  codAmount: true,
  currencyCode: true,
  destinationCity: true,
  destinationZone: true,
  packageItems: true,
  orderMentions: true,
  providerCreatedAt: true,
  createdAt: true,
} as const;

export class ShipmentLinkRepository {
  findShipment(storeId: string, shipmentId: string) {
    return prisma.courierShipment.findFirst({ where: { id: shipmentId, storeId }, select: shipmentSelect });
  }

  findOrder(storeId: string, orderId: string) {
    return prisma.order.findFirst({ where: { id: orderId, storeId }, select: { id: true, name: true } });
  }

  async myshopifyDomain(storeId: string) {
    return (await prisma.store.findUnique({ where: { id: storeId }, select: { myshopifyDomain: true } }))?.myshopifyDomain ?? null;
  }

  /** What people said about this shipment: whether one linked or unlinked it, and the orders they said it does not belong to. */
  async personDecisions(shipmentId: string) {
    const rows = await prisma.courierShipmentOrderLink.findMany({ where: { shipmentId, method: 'MANUAL' }, select: { action: true, orderId: true } });
    return {
      // A person has touched the link, so automation must leave it alone.
      handled: rows.some((row) => row.action !== 'REJECTED'),
      refusedOrderIds: new Set(rows.flatMap((row) => (row.action === 'REJECTED' && row.orderId ? [row.orderId] : []))),
    };
  }

  async ordersByReference(storeId: string, reference: string) {
    const forms = orderLookupForms(reference);
    const rows = await prisma.order.findMany({
      where: {
        storeId,
        OR: [{ name: { in: forms.names } }, ...(forms.shopifyOrderId ? [{ shopifyOrderId: forms.shopifyOrderId }] : [])],
      },
      select: { id: true, name: true, shopifyOrderId: true, shopifyCreatedAt: true, processedAt: true },
      take: 5,
    });
    return rows.map((row) => ({
      id: row.id,
      placedAt: placedAt(row),
      field: forms.names.includes(row.name) ? ('name' as const) : ('shopifyOrderId' as const),
    }));
  }

  /** Other shipments of the store, not replaced by a successor, whose reference is the same. */
  otherShipmentsWithReference(storeId: string, shipmentId: string, reference: string, shopHandle: string | null) {
    return prisma.courierShipment.count({
      where: { storeId, id: { not: shipmentId }, successorShipmentId: null, merchantReference: { in: shipmentReferenceForms(reference, shopHandle) } },
    });
  }

  /** Orders whose fulfilment holds this tracking number (`trackingKey` form). */
  async ordersByTracking(storeId: string, key: string) {
    const rows = await prisma.orderTracking.findMany({ where: { storeId, numbers: { has: key } }, select: { order: { select: { id: true, shopifyCreatedAt: true, processedAt: true } } }, take: 5 });
    return rows.map(({ order }) => ({ id: order.id, placedAt: placedAt(order) }));
  }

  otherShipmentsWithTracking(storeId: string, shipmentId: string, trackingNumber: string, key: string) {
    return prisma.courierShipment.count({ where: { storeId, id: { not: shipmentId }, successorShipmentId: null, trackingNumber: { in: [trackingNumber, key] } } });
  }

  /** Unlinked shipments an exact match could still link, newest first, that nobody has handled by hand. */
  async pendingForMatching(storeId: string, limit: number) {
    return prisma.$queryRaw<Array<{ id: string }>>`
      SELECT s."id" FROM "CourierShipment" s
      WHERE s."storeId" = ${storeId}::uuid AND s."linkedOrderId" IS NULL AND s."successorShipmentId" IS NULL
        AND (s."merchantReference" IS NOT NULL OR EXISTS (SELECT 1 FROM "OrderTracking" t WHERE t."storeId" = s."storeId" AND t."numbers" @> ARRAY[UPPER(s."trackingNumber")]))
        AND NOT EXISTS (SELECT 1 FROM "CourierShipmentOrderLink" l WHERE l."shipmentId" = s."id" AND l."method" = 'MANUAL' AND l."action" <> 'REJECTED')
      ORDER BY s."lastSeenAt" DESC, s."id" LIMIT ${limit}`;
  }

  /** The store's own domain when it has a courier, else null: most stores have none and need nothing more. */
  async courierStore(storeId: string) {
    const store = await prisma.store.findUnique({ where: { id: storeId }, select: { myshopifyDomain: true, courierConnections: { select: { id: true }, take: 1 } } });
    return store && store.courierConnections.length > 0 ? { myshopifyDomain: store.myshopifyDomain } : null;
  }

  /** Waiting shipments that may belong to an order that was just saved. */
  pendingForOrder(storeId: string, references: string[], trackingNumbers: string[]) {
    return prisma.courierShipment.findMany({
      where: {
        storeId, linkedOrderId: null, successorShipmentId: null, orderLinks: { none: BY_HAND },
        OR: [{ merchantReference: { in: references } }, ...(trackingNumbers.length > 0 ? [{ trackingNumber: { in: trackingNumbers } }] : [])],
      },
      select: { id: true },
      take: 20,
    });
  }

  async listUnmatched(storeId: string, limit: number, cursor?: string) {
    const rows = await prisma.courierShipment.findMany({
      where: { storeId, linkedOrderId: null, successorShipmentId: null },
      orderBy: [{ statusOccurredAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
      select: shipmentSelect,
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    return { rows: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit]!.id : null };
  }

  /** How many shipments are waiting for an order (the same filter as the list). */
  countUnmatched(storeId: string) {
    return prisma.courierShipment.count({ where: { storeId, linkedOrderId: null, successorShipmentId: null } });
  }

  /** Every shipment linked to the order, newest first, with the fields the outcome needs. */
  shipmentsForOrder(storeId: string, orderId: string) {
    return prisma.courierShipment.findMany({
      where: { storeId, linkedOrderId: orderId },
      orderBy: [{ statusOccurredAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
      select: { ...shipmentSelect, rawType: true, rawState: true, codAmount: true },
    });
  }

  async history(storeId: string, shipmentId: string) {
    const rows = await prisma.courierShipmentOrderLink.findMany({
      where: { storeId, shipmentId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, orderId: true, action: true, method: true, actorUserId: true, reason: true, evidence: true, createdAt: true },
    });
    // Names are already visible to every member through the team list. Null for automatic links and unknown users.
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const ids = [...new Set(rows.flatMap((r) => (r.actorUserId && uuid.test(r.actorUserId) ? [r.actorUserId] : [])))];
    const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
    const names = new Map(users.map((u) => [u.id, u.name?.trim() || null]));
    return rows.map((r) => ({ ...r, actorName: r.actorUserId ? (names.get(r.actorUserId) ?? null) : null }));
  }

  /** A person says a suggested order is not this shipment's. One history row; the link does not change. */
  async refuseOrder(input: { storeId: string; shipmentId: string; orderId: string; actorUserId: string; evidence: Prisma.InputJsonObject }) {
    await prisma.courierShipmentOrderLink.create({ data: { ...input, action: 'REJECTED', method: 'MANUAL', reason: null } });
  }

  /**
   * Appends one history row and moves `linkedOrderId` in the same transaction. `expectCurrent` makes the change
   * conditional on the link being what the caller saw, so two writers cannot both win silently.
   */
  async writeLink(input: {
    storeId: string;
    shipmentId: string;
    expectCurrent: string | null;
    orderId: string | null;
    method: 'AUTO_EXACT' | 'MANUAL';
    actorUserId: string | null;
    reason: string | null;
    evidence: Prisma.InputJsonObject;
  }): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const moved = await tx.courierShipment.updateMany({
        where: { id: input.shipmentId, storeId: input.storeId, linkedOrderId: input.expectCurrent },
        data: { linkedOrderId: input.orderId },
      });
      if (moved.count !== 1) return false;
      await tx.courierShipmentOrderLink.create({
        data: {
          storeId: input.storeId,
          shipmentId: input.shipmentId,
          orderId: input.orderId,
          action: input.orderId ? 'LINKED' : 'UNLINKED',
          method: input.method,
          actorUserId: input.actorUserId,
          reason: input.reason,
          evidence: input.evidence,
        },
      });
      return true;
    });
  }
}

export const shipmentLinkRepository = new ShipmentLinkRepository();
