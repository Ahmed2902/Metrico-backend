import { prisma } from '../../../lib/prisma.js';

export const purchaseTestRepository = {
  findStoreShopId(storeId: string) {
    return prisma.store.findUnique({
      where: { id: storeId },
      select: { shopifyShopId: true },
    });
  },

  listRecentTestOrders(storeId: string, since: Date) {
    return prisma.order.findMany({
      where: {
        storeId,
        isTest: true,
        cancelledAt: null,
        shopifyCreatedAt: { gte: since },
      },
      select: {
        id: true,
        name: true,
        shopifyCreatedAt: true,
        processedAt: true,
        currentTotalAmount: true,
        currencyCode: true,
      },
      orderBy: { shopifyCreatedAt: 'desc' },
      take: 20,
    });
  },

  findTestOrder(storeId: string, orderId: string) {
    return prisma.order.findFirst({
      where: { id: orderId, storeId, isTest: true, cancelledAt: null },
      select: { id: true },
    });
  },

  findQueuedPurchaseTest(destinationId: string, orderId: string) {
    return prisma.conversionDelivery.findUnique({
      where: {
        destinationId_sourceOrderId_eventName: {
          destinationId,
          sourceOrderId: orderId,
          eventName: 'PURCHASE',
        },
      },
      select: {
        id: true,
        eventKey: true,
        status: true,
        reasonCode: true,
        eventAt: true,
        deliveredAt: true,
        matchCoverage: true,
        shopifyOrderId: true,
        value: true,
        currencyCode: true,
      },
    });
  },

  findTestDelivery(storeId: string, id: string) {
    return prisma.conversionDelivery.findFirst({
      where: { id, storeId, isTestDelivery: true },
      select: {
        id: true,
        eventKey: true,
        provider: true,
        status: true,
        reasonCode: true,
        lastError: true,
        providerRequestId: true,
        deliveredAt: true,
        eventAt: true,
        matchCoverage: true,
        shopifyOrderId: true,
        value: true,
        currencyCode: true,
      },
    });
  },
};
