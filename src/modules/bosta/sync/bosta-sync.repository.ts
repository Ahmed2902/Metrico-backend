import type { ShipmentStatus } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';

/** Statuses that can still change. A delivered, returned or cancelled shipment is not polled. */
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
      select: { id: true, providerShipmentId: true, rawType: true, rawState: true, status: true },
      take: limit,
    });
  }

  /** Remember that Bosta was asked, so an unchanged shipment moves to the back of the queue. */
  async markChecked(shipmentId: string, place: { city?: string; district?: string } = {}) {
    await prisma.courierShipment.update({ where: { id: shipmentId }, data: { lastSeenAt: new Date() } });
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
