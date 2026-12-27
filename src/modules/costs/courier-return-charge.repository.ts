import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { feeCost, type FeeVatMode } from './fee-vat.js';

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
      Array<{ id: string; storeId: string; linkedOrderId: string; shippingFeeAmount: Prisma.Decimal; currencyCode: string; trackingNumber: string | null; statusOccurredAt: Date | null; feeVat: FeeVatMode | null; feeVatPercent: Prisma.Decimal | null; getsVatBack: boolean | null }>
    >(Prisma.sql`
      SELECT s."id", s."storeId", s."linkedOrderId", s."shippingFeeAmount", s."currencyCode", s."trackingNumber", s."statusOccurredAt", c."feeVat"::text AS "feeVat", c."feeVatPercent", t."getsVatBack"
      FROM "CourierShipment" s
      JOIN "CourierConnection" c ON c."id" = s."courierConnectionId"
      JOIN "Store" t ON t."id" = s."storeId"
      WHERE s."kind" IN ('RETURN_TO_SENDER', 'CUSTOMER_RETURN')
        AND s."status" = 'RETURNED'
        AND s."linkedOrderId" IS NOT NULL
        AND s."successorShipmentId" IS NULL
        -- The fee read after it came back: this cost is written once.
        AND s."feeFinal"
        AND s."shippingFeeAmount" IS NOT NULL AND s."shippingFeeAmount" > 0
        AND s."currencyCode" IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM "ReturnLossCost" r WHERE r."storeId" = s."storeId" AND r."eventId" = 'courier-return-fee:' || s."id"::text)
      ORDER BY s."updatedAt" ASC
      LIMIT ${limit}`);
    return rows.map((r) => ({
      shipmentId: r.id,
      storeId: r.storeId,
      orderId: r.linkedOrderId,
      fee: feeCost(Number(r.shippingFeeAmount.toString()), { vat: r.feeVat, percent: r.feeVatPercent === null ? null : Number(r.feeVatPercent.toString()) }, r.getsVatBack),
      currencyCode: r.currencyCode,
      trackingNumber: r.trackingNumber,
      returnedAt: r.statusOccurredAt,
    }));
  }
}
