import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { lineRuleOf, type LineRule } from '../feature-flags/index.js';
import { lineTaxSelect, orderTaxSelect } from '../shopify/index.js';
import { readWithNetTotals, type withNetTotals } from './net-totals.repository.js';
import type { ReturnLossEntry } from './return-loss.js';

const num = (value: { toString(): string }) => Number(value.toString());

const orderSelect = (rule: LineRule) => ({
  id: true,
  name: true,
  shopifyCreatedAt: true,
  currencyCode: true,
  cancelledAt: true,
  displayFulfillmentStatus: true,
  ...orderTaxSelect(rule),
  lineItems: {
    select: {
      id: true,
      variantId: true,
      productId: true,
      title: true,
      sku: true,
      quantity: true,
      currentQuantity: true,
      discountedTotal: true,
      originalTotal: true,
      totalDiscount: true,
      discountAllocations: true,
      ...lineTaxSelect(rule),
      refundLines: { select: { quantity: true, subtotal: true, tax: true, restocked: true, restockType: true, refund: { select: { id: true } } } },
    },
  },
  refunds: { select: { id: true, totalRefunded: true, _count: { select: { lineItems: true } } } },
}) as const;
type StoredOrder = Prisma.OrderGetPayload<{ select: ReturnType<typeof orderSelect> }>;
export type ReturnsOrderRow = ReturnType<typeof withNetTotals<StoredOrder>>;

export class ReturnsRepository {
  storeInfo(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
  }

  /** The line rule of a report that reads several pages (docs/ORDER_DISCOUNTS.md, docs/SALES_WITHOUT_TAX.md). */
  lineRule(storeId: string) {
    return lineRuleOf(storeId);
  }

  async order(storeId: string, orderId: string): Promise<ReturnsOrderRow | null> {
    return (await readWithNetTotals(storeId, (rule) => prisma.order.findMany({ where: { id: orderId, storeId }, select: orderSelect(rule), take: 1 })))[0] ?? null;
  }

  orders(storeId: string, from: Date, to: Date, take: number, afterId?: string, known?: LineRule): Promise<ReturnsOrderRow[]> {
    return readWithNetTotals(storeId, (rule) => prisma.order.findMany({
      where: { storeId, shopifyCreatedAt: { gte: from, lte: to }, isTest: { not: true } },
      orderBy: { id: 'asc' },
      take,
      ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
      select: orderSelect(rule),
    }), known);
  }

  ordersByIds(storeId: string, ids: string[]): Promise<ReturnsOrderRow[]> {
    return readWithNetTotals(storeId, (rule) => prisma.order.findMany({ where: { storeId, id: { in: ids }, isTest: false }, select: orderSelect(rule) }));
  }

  /** Orders whose return cost Money cannot state yet: units came back and there is no inspection and no recorded cost. A recorded cost always has an amount and evidence, so it never leaves the return loss unknown. */
  async openReturns(storeId: string, currencyCode: string, window: { from: Date; to: Date } | null, skip: number, take: number, oldestFirst = false) {
    const where: Prisma.OrderWhereInput = {
      storeId,
      isTest: false,
      cancelledAt: null,
      currencyCode,
      ...(window ? { shopifyCreatedAt: { gte: window.from, lte: window.to } } : {}),
      lineItems: { some: { refundLines: { some: { quantity: { gt: 0 } } } } },
      returnInspection: { is: null },
      returnLossCosts: { none: {} },
    };
    const [total, rows] = await Promise.all([
      prisma.order.count({ where }),
      prisma.order.findMany({
        where,
        orderBy: oldestFirst ? [{ shopifyCreatedAt: 'asc' }, { id: 'asc' }] : [{ shopifyCreatedAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
        select: {
          id: true,
          name: true,
          shopifyCreatedAt: true,
          currencyCode: true,
          lineItems: {
            where: { refundLines: { some: { quantity: { gt: 0 } } } },
            select: { title: true, sku: true, refundLines: { select: { quantity: true, restocked: true } } },
          },
          refunds: { select: { totalRefunded: true, shopifyCreatedAt: true } },
        },
      }),
    ]);
    return { total, rows };
  }

  async inspections(orderIds: string[]) {
    const rows = await prisma.returnInspection.findMany({ where: { orderId: { in: orderIds } } });
    return new Map(rows.map((r) => [r.orderId, r]));
  }

  upsertInspection(storeId: string, orderId: string, userId: string | null, condition: 'RECOVERABLE' | 'LOST', note: string | null) {
    return prisma.returnInspection.upsert({
      where: { orderId },
      create: { storeId, orderId, condition, note, createdByUserId: userId },
      update: { condition, note, createdByUserId: userId },
    });
  }

  async costs(orderIds: string[]) {
    const rows = await prisma.returnLossCost.findMany({ where: { orderId: { in: orderIds } }, orderBy: { createdAt: 'asc' } });
    const out = new Map<string, Array<ReturnLossEntry & { id: string }>>();
    for (const r of rows) {
      const entry: ReturnLossEntry & { id: string } = {
        id: r.id,
        component: r.component,
        amount: num(r.amount),
        currency: r.currencyCode,
        source: r.source,
        evidenced: r.evidenced,
        confirmed: r.confirmedAt !== null,
        eventId: r.eventId,
        ...(r.incurredAt ? { incurredAt: r.incurredAt.toISOString().slice(0, 10) } : {}),
        ...(r.confirmedAt ? { confirmedAt: r.confirmedAt.toISOString().slice(0, 10) } : {}),
        ...(r.reversesEventId ? { reverses: r.reversesEventId } : {}),
        ...(r.correctsEventId ? { corrects: r.correctsEventId } : {}),
        ...(r.attachedTo ? { attachedTo: r.attachedTo } : {}),
        ...(r.allocation ? { allocation: r.allocation as Record<string, number> } : {}),
      };
      out.set(r.orderId, [...(out.get(r.orderId) ?? []), entry]);
    }
    return out;
  }

  /** Confirmed costs whose confirmation falls in the window. */
  async costsConfirmedBetween(storeId: string, from: Date, to: Date) {
    const rows = await prisma.returnLossCost.findMany({
      where: { storeId, confirmedAt: { gte: from, lte: to }, evidenced: true },
      select: { amount: true, currencyCode: true, confirmedAt: true },
    });
    return rows.map((r) => ({ amount: num(r.amount), currency: r.currencyCode, confirmedAt: r.confirmedAt }));
  }

  /** Total of evidenced costs not confirmed yet, in one currency. */
  async pendingCostTotal(storeId: string, currency: string) {
    const agg = await prisma.returnLossCost.aggregate({ where: { storeId, confirmedAt: null, evidenced: true, currencyCode: currency }, _sum: { amount: true } });
    return agg._sum.amount === null ? 0 : num(agg._sum.amount);
  }

  findCost(storeId: string, eventId: string) {
    return prisma.returnLossCost.findUnique({ where: { storeId_eventId: { storeId, eventId } } });
  }

  eventExists(storeId: string, orderId: string, eventId: string) {
    return prisma.returnLossCost.count({ where: { storeId, orderId, eventId } }).then((n) => n > 0);
  }

  orderBelongsToStore(storeId: string, orderId: string) {
    return prisma.order.count({ where: { id: orderId, storeId } }).then((n) => n > 0);
  }

  /** Inserts once per (store, eventId). A replay or a lost race returns the row that is already there. */
  async createCostOnce(data: Prisma.ReturnLossCostUncheckedCreateInput) {
    try {
      return { row: await prisma.returnLossCost.create({ data }), created: true };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const row = await prisma.returnLossCost.findUnique({ where: { storeId_eventId: { storeId: data.storeId, eventId: data.eventId } } });
        if (row) return { row, created: false };
      }
      throw error;
    }
  }
}
