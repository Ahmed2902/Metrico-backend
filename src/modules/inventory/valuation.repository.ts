import { prisma } from '../../lib/prisma.js';

/** Which collections each product is in, for valuation by collection. */
export class ValuationRepository {
  async collectionsByProduct(storeId: string, productIds: string[]): Promise<Map<string, Array<{ id: string; title: string }>>> {
    if (productIds.length === 0) return new Map();
    const rows = await prisma.productCollection.findMany({
      where: { productId: { in: productIds }, collection: { storeId, deletedAt: null } },
      select: { productId: true, collection: { select: { id: true, title: true } } },
    });
    const out = new Map<string, Array<{ id: string; title: string }>>();
    for (const r of rows) out.set(r.productId, [...(out.get(r.productId) ?? []), r.collection]);
    return out;
  }
}
