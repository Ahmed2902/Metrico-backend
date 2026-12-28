import { livePrisma, prisma } from '../../lib/prisma.js';
import { DEMO_PRODUCT_LIMIT } from './demo.config.js';

export class DemoCatalogRepository {
  findStore(storeId: string) {
    return livePrisma.store.findUnique({
      where: { id: storeId },
      select: {
        id: true,
        name: true,
        shopifyShopId: true,
        myshopifyDomain: true,
        currencyCode: true,
        ianaTimezone: true,
      },
    });
  }

  findProducts(storeId: string) {
    return livePrisma.product.findMany({
      where: { storeId, deletedAt: null, variants: { some: { storeId, deletedAt: null } } },
      select: {
        id: true,
        shopifyProductId: true,
        title: true,
        handle: true,
        rawJson: true,
        variants: {
          where: { storeId, deletedAt: null },
          select: { id: true, shopifyVariantId: true, title: true, price: true, sku: true },
          orderBy: { id: 'asc' },
          take: 1,
        },
      },
      orderBy: { id: 'asc' },
      take: DEMO_PRODUCT_LIMIT,
    });
  }

  /** Remembered at most once an hour, so a page with twenty reads writes nothing twenty times. */
  async opened(storeId: string, at: Date) {
    await livePrisma.store.updateMany({
      where: { id: storeId, OR: [{ demoOpenedAt: null }, { demoOpenedAt: { lt: new Date(at.getTime() - 3_600_000) } }] },
      data: { demoOpenedAt: at },
    });
  }

  /** The stores whose demo is likely to be opened: last opened first, then the newest stores, who have nothing of their own to look at yet. */
  likelyToOpen(take: number) {
    return livePrisma.store.findMany({
      where: { products: { some: { deletedAt: null, variants: { some: { deletedAt: null } } } } },
      select: { id: true },
      orderBy: [{ demoOpenedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      take,
    });
  }
}

export const demoCatalogRepository = new DemoCatalogRepository();

/** What the earlier advice of the demo is about: a campaign that got more budget four weeks ago and the two products that sell every day. Reads the demo store. */
export async function demoAdviceSubjects(storeId: string) {
  const [campaign, stock] = await Promise.all([
    prisma.advertisingCampaign.findFirst({ where: { account: { storeId }, name: { contains: 'Creative fatigue' } }, select: { id: true, name: true } }),
    prisma.inventoryForecastSnapshot.findMany({ where: { storeId }, distinct: ['variantId'], orderBy: { variantId: 'asc' }, select: { variant: { select: { id: true, product: { select: { title: true } } } } } }),
  ]);
  const products = stock.map(({ variant }) => ({ id: variant.id, name: variant.product.title }));
  return { campaign, restocked: products[0] ?? null, waiting: products[1] ?? null };
}
