import { prisma } from '../../lib/prisma.js';

const ORDER_HISTORY = 'OrdersRefunds';

export class VatSwitchRepository {
  /**
   * Stores with a working Shopify connection whose VAT rule nobody has decided yet: no row for sales without tax, and the
   * discount rule not switched off by hand. A row, on or off, is a decision and is never changed here.
   */
  async undecided() {
    const stores = await prisma.store.findMany({
      where: {
        shopifyConnection: { is: { status: 'ACTIVE' } },
        featureFlags: { none: { OR: [{ key: 'sales-without-tax' }, { key: 'order-discount-net', enabled: false }] } },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return stores.map((store) => store.id);
  }

  /** When the store's orders were last read from Shopify in full, and the newest attempt to do so. */
  async orderHistory(storeId: string) {
    const runs = { provider: 'SHOPIFY' as const, resourceType: ORDER_HISTORY, shopifyConnection: { is: { storeId } } };
    const [read, attempt] = await Promise.all([
      prisma.syncRun.findFirst({ where: { ...runs, status: 'SUCCEEDED' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
      prisma.syncRun.findFirst({ where: runs, orderBy: { createdAt: 'desc' }, select: { createdAt: true, status: true } }),
    ]);
    return { readAt: read?.createdAt ?? null, attemptAt: attempt?.createdAt ?? null, running: attempt?.status === 'RUNNING' };
  }
}
