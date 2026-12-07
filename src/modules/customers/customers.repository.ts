import { prisma } from '../../lib/prisma.js';

const CHUNK = 2_000;

export interface OrderCustomerRow {
  orderId: string;
  customerKey: string | null;
  customerOrderIndex: number | null;
  /** First-touch attribution source, where Metrico kept one. */
  channel: string | null;
  /** The product with the largest line on the order. */
  firstProduct: { id: string; name: string } | null;
}

const clean = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase().slice(0, 60);
  return text.length > 0 ? text : null;
};

/** Reads only what the customer aggregates need: a hashed key, Shopify's order index and non-personal order attributes. */
export class CustomersRepository {
  async storeSettings(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
  }

  async rows(storeId: string, orderIds: string[]): Promise<Map<string, OrderCustomerRow>> {
    const out = new Map<string, OrderCustomerRow>();
    for (let i = 0; i < orderIds.length; i += CHUNK) {
      const ids = orderIds.slice(i, i + CHUNK);
      const orders = await prisma.order.findMany({
        where: { storeId, id: { in: ids } },
        select: {
          id: true,
          customerKey: true,
          customerOrderIndex: true,
          journeyTouches: true,
          lineItems: { where: { productId: { not: null } }, select: { productId: true, title: true, discountedTotal: true }, orderBy: { discountedTotal: 'desc' }, take: 1 },
        },
      });
      for (const o of orders) {
        const touches = Array.isArray(o.journeyTouches) ? (o.journeyTouches as Array<Record<string, unknown>>) : [];
        const top = o.lineItems[0];
        out.set(o.id, {
          orderId: o.id,
          customerKey: o.customerKey,
          customerOrderIndex: o.customerOrderIndex,
          channel: clean(touches[0]?.utmSource),
          firstProduct: top?.productId ? { id: top.productId, name: top.title.slice(0, 120) } : null,
        });
      }
    }
    return out;
  }
}
