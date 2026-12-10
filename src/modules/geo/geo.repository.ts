import { prisma } from '../../lib/prisma.js';

export const PRODUCT_LIMIT = 200;
export const SESSION_LIMIT = 3000;

export const geoRepository = {
  readOverviewInputs(storeId: string, from: Date, to: Date) {
    return Promise.all([
      prisma.store.findUniqueOrThrow({
        where: { id: storeId },
        select: { currencyCode: true, myshopifyDomain: true, primaryDomainUrl: true,
          shopifyConnection: { select: { status: true, lastSyncedAt: true } } },
      }),
      prisma.product.findMany({
        where: { storeId, deletedAt: null, status: 'ACTIVE' },
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        take: PRODUCT_LIMIT + 1,
        select: { id: true, title: true, handle: true, vendor: true, productType: true,
          status: true, rawJson: true,
          variants: { where: { deletedAt: null }, take: 20,
            select: { price: true, availableForSale: true } } },
      }),
      prisma.storefrontSession.findMany({
        where: { storeId, startedAt: { gte: from, lte: to } },
        orderBy: [{ startedAt: 'desc' }, { id: 'asc' }],
        take: SESSION_LIMIT + 1,
        select: { orderId: true, touches: { orderBy: { ordinal: 'asc' }, take: 25,
        select: { referrerUrl: true, utmSource: true } } },
    }),
    ]);
  },

  findLinkedOrders(storeId: string, orderIds: string[], currencyCode: string) {
    return prisma.order.findMany({
      where: { storeId, id: { in: orderIds }, isTest: false, cancelledAt: null, currencyCode },
      select: { id: true, currentTotalAmount: true },
    });
  },
};
