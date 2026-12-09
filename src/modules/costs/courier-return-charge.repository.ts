import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';

/** The event id of the return-shipping cost of one courier return leg. One leg, one cost, however often the sweep runs. */
export const courierReturnEventId = (shipmentId: string) => `courier-return-fee:${shipmentId}`;

export interface CourierReturnLeg {
  shipmentId: string;
  storeId: string;
  orderId: string;
  fee: number;
  currencyCode: string;
  trackingNumber: string | null;
  returnedAt: Date | null;
}

/** Return legs that came back, carry a fee and a currency, and have no cost recorded yet. */
export class CourierReturnChargeRepository {
  async pendingLegs(limit: number): Promise<CourierReturnLeg[]> {
    const rows = await prisma.$queryRaw<
      Array<{ id: string; storeId: string; linkedOrderId: string; shippingFeeAmount: Prisma.Decimal; currencyCode: string; trackingNumber: string | null; statusOccurredAt: Date | null }>
    >(Prisma.sql`
      SELECT s."id", s."storeId", s."linkedOrderId", s."shippingFeeAmount", s."currencyCode", s."trackingNumber", s."statusOccurredAt"
      FROM "CourierShipment" s
      WHERE s."kind" IN ('RETURN_TO_SENDER', 'CUSTOMER_RETURN')
        AND s."status" = 'RETURNED'
        AND s."linkedOrderId" IS NOT NULL
        AND s."successorShipmentId" IS NULL
        AND s."shippingFeeAmount" IS NOT NULL AND s."shippingFeeAmount" > 0
        AND s."currencyCode" IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM "ReturnLossCost" c WHERE c."storeId" = s."storeId" AND c."eventId" = 'courier-return-fee:' || s."id"::text)
      ORDER BY s."updatedAt" ASC
      LIMIT ${limit}`);
    return rows.map((r) => ({
      shipmentId: r.id,
      storeId: r.storeId,
      orderId: r.linkedOrderId,
      fee: Number(r.shippingFeeAmount.toString()),
      currencyCode: r.currencyCode,
      trackingNumber: r.trackingNumber,
      returnedAt: r.statusOccurredAt,
    }));
  }
}
