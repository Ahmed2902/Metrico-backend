import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';

export class BillingRepository {
  findSubscription(storeId: string) {
    return prisma.storeSubscription.findUnique({ where: { storeId } });
  }

  createSubscription(data: Prisma.StoreSubscriptionUncheckedCreateInput) {
    return prisma.storeSubscription.create({ data });
  }

  updateSubscription(storeId: string, data: Prisma.StoreSubscriptionUncheckedUpdateInput) {
    return prisma.storeSubscription.update({ where: { storeId }, data });
  }

  /** Update guarded by a fence (verification time and connection generation) instead of storeId alone. */
  updateSubscriptionFenced(
    where: Prisma.StoreSubscriptionWhereUniqueInput,
    data: Prisma.StoreSubscriptionUncheckedUpdateInput,
  ) {
    return prisma.storeSubscription.update({ where, data });
  }

  findStoreDomain(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { myshopifyDomain: true } });
  }

  findShopifyConnectionStatus(storeId: string) {
    return prisma.store.findUnique({
      where: { id: storeId },
      select: { shopifyConnection: { select: { status: true } } },
    });
  }

  findAdConnections(storeId: string) {
    return prisma.store.findUnique({
      where: { id: storeId },
      select: { adConnections: { select: { provider: true, status: true } } },
    });
  }

  findStoreForShopifySync(storeId: string) {
    return prisma.store.findUnique({
      where: { id: storeId },
      select: {
        shopifyShopId: true,
        myshopifyDomain: true,
        shopifyConnection: { select: { status: true, installedAt: true } },
      },
    });
  }
}

export const billingRepository = new BillingRepository();
