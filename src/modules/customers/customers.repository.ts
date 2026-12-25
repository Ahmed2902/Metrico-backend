import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { orderDiscountNetEnabled } from '../feature-flags/index.js';
import { largestLine } from './first-product.js';

const CHUNK = 2_000;

export interface OrderCustomerRow {
  orderId: string;
  customerKey: string | null;
  customerOrderIndex: number | null;
  /** First-touch attribution source, where Metrico kept one. */
  channel: string | null;
  /** The product with the largest line on the order. */
  firstProduct: { id: string; name: string } | null;
  /** The order has products, but a line that cannot be read could be the largest (docs/ORDER_DISCOUNTS.md). */
  firstProductUnknown: boolean;
  /** The paid campaign Metrico credited the order to, `PROVIDER:platformCampaignId`. Null for organic or unattributed orders. */
  campaign: string | null;
}

export interface OrderDiscountRow {
  orderId: string;
  discountCodes: string[];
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

  /** The latest finished order-history import: its mode, and whether any import since customer sync went on was denied by Shopify. */
  async lastOrderImport(storeId: string): Promise<{ mode: string | null; deniedRecently: boolean } | null> {
    const runs = await prisma.syncRun.findMany({
      where: { provider: 'SHOPIFY', resourceType: 'OrdersRefunds', shopifyConnection: { storeId }, status: { in: ['SUCCEEDED', 'FAILED'] } },
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: { mode: true, status: true, lastError: true },
    });
    const latestSuccess = runs.find((run) => run.status === 'SUCCEEDED');
    if (!latestSuccess) return null;
    return { mode: latestSuccess.mode, deniedRecently: runs.some((run) => run.status === 'FAILED' && /ACCESS_DENIED|access denied|not approved/i.test(run.lastError ?? '')) };
  }

  async rows(storeId: string, orderIds: string[]): Promise<Map<string, OrderCustomerRow>> {
    const out = new Map<string, OrderCustomerRow>();
    const discountNet = await orderDiscountNetEnabled(storeId);
    for (let i = 0; i < orderIds.length; i += CHUNK) {
      const ids = orderIds.slice(i, i + CHUNK);
      const campaigns = await this.campaigns(storeId, ids);
      const orders = await prisma.order.findMany({
        where: { storeId, id: { in: ids } },
        select: {
          id: true,
          customerKey: true,
          customerOrderIndex: true,
          journeyTouches: true,
          currencyCode: true,
          lineItems: {
            where: { productId: { not: null } },
            select: { productId: true, title: true, originalTotal: true, discountedTotal: true, totalDiscount: discountNet, discountAllocations: discountNet },
            orderBy: [{ discountedTotal: 'desc' }, ...(discountNet ? [{ id: 'asc' as const }] : [])],
            ...(discountNet ? {} : { take: 1 }),
          },
        },
      });
      for (const o of orders) {
        const touches = Array.isArray(o.journeyTouches) ? (o.journeyTouches as Array<Record<string, unknown>>) : [];
        const top = discountNet ? largestLine(o.lineItems, o.currencyCode) : o.lineItems[0];
        out.set(o.id, {
          orderId: o.id,
          customerKey: o.customerKey,
          customerOrderIndex: o.customerOrderIndex,
          channel: clean(touches[0]?.utmSource),
          firstProduct: top !== 'UNKNOWN' && top?.productId ? { id: top.productId, name: top.title.slice(0, 120) } : null,
          firstProductUnknown: top === 'UNKNOWN',
          campaign: campaigns.get(o.id) ?? null,
        });
      }
    }
    return out;
  }

  /** Discount codes of each order. Codes are the merchant's own, not customer data. */
  async discountCodes(storeId: string, orderIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    for (let i = 0; i < orderIds.length; i += CHUNK) {
      const rows = await prisma.order.findMany({ where: { storeId, id: { in: orderIds.slice(i, i + CHUNK) } }, select: { id: true, discountCodes: true } });
      for (const row of rows) out.set(row.id, row.discountCodes);
    }
    return out;
  }

  /** The paid campaign of each order's winning touch in Metrico's first-party attribution. Meta and Instagram are one platform. */
  private async campaigns(storeId: string, orderIds: string[]): Promise<Map<string, string>> {
    const rows = await prisma.$queryRaw<Array<{ orderId: string; provider: string | null; campaign: string | null }>>(Prisma.sql`
      SELECT e."orderId", e."provider", e."touches" -> e."winningIndex" ->> 'campaignExternalId' AS campaign
      FROM "OrderAttributionEvidence" e
      WHERE e."storeId" = ${storeId}::uuid AND e."orderId" = ANY(${orderIds}::uuid[]) AND e."supersededAt" IS NULL
        AND e."state" = 'ATTRIBUTED' AND e."paid" = TRUE AND e."winningIndex" IS NOT NULL`);
    const out = new Map<string, string>();
    for (const row of rows) {
      if (!row.provider || !row.campaign) continue;
      out.set(row.orderId, `${row.provider === 'INSTAGRAM' ? 'META' : row.provider}:${row.campaign}`);
    }
    return out;
  }
}
