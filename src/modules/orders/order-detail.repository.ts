import { prisma } from '../../lib/prisma.js';

export class OrderDetailRepository {
  /** Fields that only this view needs; everything else comes from the module that owns it. */
  async extras(storeId: string, orderId: string) {
    const [order, connected] = await Promise.all([
      prisma.order.findFirst({
        where: { id: orderId, storeId },
        select: {
          id: true,
          isB2B: true,
          customerOrderIndex: true,
          daysToConversion: true,
          customerJourneyReady: true,
          region: { select: { status: true, method: true, countryCode: true, regionKey: true, rawProvince: true, rawProvinceCode: true, rawCity: true } },
          lineItems: { select: { refundLines: { select: { quantity: true } } } },
        },
      }),
      prisma.courierConnection.count({ where: { storeId, provider: 'BOSTA', status: { in: ['ACTIVE', 'REAUTH_REQUIRED'] } } }),
    ]);
    if (!order) return null;
    const refundedQuantity = order.lineItems.reduce((sum, line) => sum + line.refundLines.reduce((s, r) => s + r.quantity, 0), 0);
    return {
      isB2B: order.isB2B,
      customer: { customerOrderIndex: order.customerOrderIndex, daysToConversion: order.daysToConversion, customerJourneyReady: order.customerJourneyReady },
      region: order.region,
      refundedQuantity,
      courierConnected: connected > 0,
    };
  }
}
