import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { orderLookupForms, shipmentReferenceForms } from './shipment-matching.js';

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

  /** A person has touched this shipment's link, so automation must leave it alone. */
  async hasManualHistory(shipmentId: string) {
    return (await prisma.courierShipmentOrderLink.count({ where: { shipmentId, method: 'MANUAL' } })) > 0;
  }

  async ordersByReference(storeId: string, reference: string) {
    const forms = orderLookupForms(reference);
    const rows = await prisma.order.findMany({
      where: {
        storeId,
        OR: [{ name: { in: forms.names } }, ...(forms.shopifyOrderId ? [{ shopifyOrderId: forms.shopifyOrderId }] : [])],
      },
      select: { id: true, name: true, shopifyOrderId: true },
      take: 5,
    });
    return rows.map((row) => ({
      id: row.id,
      field: forms.names.includes(row.name) ? ('name' as const) : ('shopifyOrderId' as const),
    }));
  }

  /** Other shipments of the store, not replaced by a successor, whose reference is the same. */
  otherShipmentsWithReference(storeId: string, shipmentId: string, reference: string, shopHandle: string | null) {
    return prisma.courierShipment.count({
      where: { storeId, id: { not: shipmentId }, successorShipmentId: null, merchantReference: { in: shipmentReferenceForms(reference, shopHandle) } },
    });
  }

  /** Unlinked shipments that carry a reference, newest first, that nobody has handled by hand. */
  pendingForMatching(storeId: string, limit: number) {
    return prisma.courierShipment.findMany({
      where: { storeId, linkedOrderId: null, successorShipmentId: null, merchantReference: { not: null }, orderLinks: { none: { method: 'MANUAL' } } },
      orderBy: { lastSeenAt: 'desc' },
      select: { id: true },
      take: limit,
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
