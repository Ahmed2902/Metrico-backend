import { prisma } from '../../lib/prisma.js';

export class ShipmentDetailRepository {
  find(storeId: string, shipmentId: string) {
    return prisma.courierShipment.findFirst({
      where: { id: shipmentId, storeId },
      select: {
        id: true,
        provider: true,
        providerShipmentId: true,
        trackingNumber: true,
        merchantReference: true,
        kind: true,
        rawType: true,
        status: true,
        rawState: true,
        rawStatusLabel: true,
        statusOccurredAt: true,
        codAmount: true,
        currencyCode: true,
        shippingFeeAmount: true,
        codFeeAmount: true,
        feeFinal: true,
        deliveryAttempts: true,
        feeDetails: true,
        destinationCity: true,
        destinationZone: true,
        providerCreatedAt: true,
        providerUpdatedAt: true,
        lastSeenAt: true,
        createdAt: true,
        successorShipmentId: true,
        linkedOrderId: true,
        linkedOrder: { select: { id: true, name: true, currencyCode: true, currentTotalAmount: true, shopifyCreatedAt: true } },
        predecessors: { select: { id: true, trackingNumber: true, status: true } },
        events: {
          orderBy: { occurredAt: 'asc' },
          select: { id: true, occurredAt: true, status: true, rawType: true, rawState: true, source: true, evidence: true, recordedAt: true },
        },
        orderLinks: {
          orderBy: { createdAt: 'desc' },
          select: { id: true, orderId: true, action: true, method: true, actorUserId: true, reason: true, createdAt: true },
        },
      },
    });
  }
}
