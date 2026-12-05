import { prisma } from '../../lib/prisma.js';

export class BillingReconciliationRepository {
  findDueSubscriptions(input: { limit: number; staleBefore: Date; afterStoreId?: string }) {
    return prisma.storeSubscription.findMany({
      where: {
        provider: 'SHOPIFY',
        status: 'ACTIVE',
        ...(input.afterStoreId ? { storeId: { gt: input.afterStoreId } } : {}),
        OR: [{ lastVerifiedAt: null }, { lastVerifiedAt: { lte: input.staleBefore } }],
      },
      orderBy:
        input.afterStoreId === undefined
          ? [{ lastVerifiedAt: 'asc' }, { updatedAt: 'asc' }]
          : [{ storeId: 'asc' }],
      take: input.limit,
      select: { storeId: true },
    });
  }
}

export const billingReconciliationRepository = new BillingReconciliationRepository();
