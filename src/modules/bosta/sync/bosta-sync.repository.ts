import type { ShipmentStatus } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import { bostaCurrency, FINISHED } from '../bosta.fees.js';
import { feeColumns } from '../webhook/bosta-webhook.repository.js';

/** Statuses that can still change. A finished shipment is read for its fee only. */
const CANDIDATE = { id: true, providerShipmentId: true, trackingNumber: true, rawType: true, rawState: true, status: true } as const;
const DAY_MS = 86_400_000;
/** How long after it ended a parcel without a fee is asked for again, once a day. */
const FEE_RETRY_DAYS = 14;
const OPEN: ShipmentStatus[] = ['CREATED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'RETURN_IN_PROGRESS', 'EXCEPTION', 'UNKNOWN'];

export class BostaSyncRepository {
  findActiveConnection(storeId: string) {
    return prisma.courierConnection.findFirst({
      where: { storeId, provider: 'BOSTA', status: 'ACTIVE' },
      select: { id: true, storeId: true, credentialCiphertext: true },
    });
  }

  listActiveConnections(limit: number) {
    return prisma.courierConnection.findMany({
      where: { provider: 'BOSTA', status: 'ACTIVE' },
      orderBy: [{ lastSyncedAt: { sort: 'asc', nulls: 'first' } }],
      select: { id: true, storeId: true, credentialCiphertext: true },
      take: limit,
    });
  }

  /** Open shipments that have not been heard about since `notSeenSince`, least recently seen first. */
  listOpenShipments(connectionId: string, notSeenSince: Date, limit: number) {
    return prisma.courierShipment.findMany({
      where: { courierConnectionId: connectionId, status: { in: OPEN }, lastSeenAt: { lt: notSeenSince } },
      orderBy: { lastSeenAt: 'asc' },
      select: CANDIDATE,
      take: limit,
    });
  }

  /** Finished shipments whose final fee was not read, newest first. A parcel that ended long ago is asked for once. */
  listWithoutFinalFee(connectionId: string, now: Date, limit: number) {
    return prisma.courierShipment.findMany({
      where: {
        courierConnectionId: connectionId,
        status: { in: FINISHED },
        feeFinal: false,
        OR: [
          { feeCheckedAt: null },
          { feeCheckedAt: { lt: new Date(now.getTime() - DAY_MS) }, statusOccurredAt: { gte: new Date(now.getTime() - FEE_RETRY_DAYS * DAY_MS) } },
        ],
      },
      orderBy: { statusOccurredAt: { sort: 'desc', nulls: 'last' } },
      select: CANDIDATE,
      take: limit,
    });
  }

  /** Shipments stored before their currency could be worked out. */
  async fillCurrency(connectionId: string) {
    const connection = await prisma.courierConnection.findUniqueOrThrow({ where: { id: connectionId }, select: { feeCurrencyCode: true, store: { select: { currencyCode: true } } } });
    const currencyCode = bostaCurrency(connection);
    if (currencyCode) await prisma.courierShipment.updateMany({ where: { courierConnectionId: connectionId, currencyCode: null }, data: { currencyCode } });
  }

  /** Remember that Bosta was asked, so an unchanged shipment moves to the back of the queue. */
  async markChecked(shipmentId: string, place: { city?: string; district?: string; fee?: number; attempts?: number; items?: number; orderMentions?: string[]; createdAt?: Date; updatedAt?: Date } = {}) {
    const now = new Date();
    const { status, connection } = await prisma.courierShipment.update({ where: { id: shipmentId }, data: { lastSeenAt: now }, select: { status: true, connection: { select: { codFeeIncluded: true } } } });
    const finished = FINISHED.includes(status);
    await prisma.courierShipment.updateMany({
      // The status may have changed since it was read: then the fee belongs to the earlier one.
      where: { id: shipmentId, status },
      data: {
        ...(finished ? { feeCheckedAt: now } : {}),
        ...feeColumns(place.fee, finished, now, connection.codFeeIncluded),
        ...(place.attempts !== undefined ? { deliveryAttempts: place.attempts } : {}),
        ...(place.items !== undefined ? { packageItems: place.items } : {}),
        ...(place.orderMentions?.length ? { orderMentions: place.orderMentions } : {}),
        ...(place.createdAt ? { providerCreatedAt: place.createdAt } : {}),
        ...(place.updatedAt ? { providerUpdatedAt: place.updatedAt } : {}),
      },
    });
    // A shipment that came in by webhook has no destination yet: fill it, and never replace one already known.
    if (place.city) await prisma.courierShipment.updateMany({ where: { id: shipmentId, destinationCity: null }, data: { destinationCity: place.city } });
    if (place.district) await prisma.courierShipment.updateMany({ where: { id: shipmentId, destinationZone: null }, data: { destinationZone: place.district } });
  }

  async markReauthRequired(connectionId: string) {
    await prisma.courierConnection.updateMany({
      where: { id: connectionId, status: 'ACTIVE' },
      data: { status: 'REAUTH_REQUIRED', lastSyncStatus: 'FAILED', lastSyncError: 'Bosta no longer accepts the API key' },
    });
  }

  async recordRun(connectionId: string, outcome: { ok: boolean; error?: string }) {
    await prisma.courierConnection.updateMany({
      where: { id: connectionId },
      data: outcome.ok
        ? { lastSyncedAt: new Date(), lastSyncStatus: 'SUCCEEDED', lastSyncError: null }
        : { lastSyncStatus: 'FAILED', lastSyncError: (outcome.error ?? 'Sync failed').slice(0, 500) },
    });
  }
}

export const bostaSyncRepository = new BostaSyncRepository();
