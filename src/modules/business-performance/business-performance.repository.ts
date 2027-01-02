import { prisma } from '../../lib/prisma.js';
import { AD_VAT_SELECT } from '../costs/index.js';
import { parcelPayment, parcelCash, parcelOrderSelect } from '../shipments/index.js';
import { courierKeeps } from './courier-keeps.js';

/** Orders per query. Large enough to keep the round trips few, small enough that the id lists Prisma builds stay short. */
const ORDER_PAGE = 2_000;

type OrderPageRow = Awaited<ReturnType<BusinessPerformanceRepository['ordersPage']>>[number];

export class BusinessPerformanceRepository {
  /** When the store's first order was placed. Null without orders. */
  async firstOrderAt(storeId: string): Promise<Date | null> {
    const first = await prisma.order.findFirst({ where: { storeId, isTest: false }, orderBy: { shopifyCreatedAt: 'asc' }, select: { shopifyCreatedAt: true } });
    return first?.shopifyCreatedAt ?? null;
  }

  storeSettings(storeId: string) {
    return prisma.store.findUnique({
      where: { id: storeId },
      select: { currencyCode: true, ianaTimezone: true, ...AD_VAT_SELECT },
    });
  }

  /** Region, products and Shopify fulfilment of the given orders (AHM-274: cost per delivered order). */
  async orderDimensions(storeId: string, orderIds: string[]) {
    const out = new Map<string, { regionKey: string | null; fulfilled: boolean; createdAt: Date; products: Array<{ productId: string; title: string }> }>();
    for (let i = 0; i < orderIds.length; i += ORDER_PAGE) {
      const rows = await prisma.order.findMany({
        where: { storeId, id: { in: orderIds.slice(i, i + ORDER_PAGE) } },
        select: { id: true, shopifyCreatedAt: true, displayFulfillmentStatus: true, region: { select: { regionKey: true } }, lineItems: { select: { productId: true, title: true } } },
      });
      for (const row of rows) {
        out.set(row.id, {
          regionKey: row.region?.regionKey ?? null,
          fulfilled: row.displayFulfillmentStatus?.toUpperCase() === 'FULFILLED',
          createdAt: row.shopifyCreatedAt,
          products: [...new Map(row.lineItems.filter((l) => l.productId).map((l) => [l.productId!, { productId: l.productId!, title: l.title }])).values()],
        });
      }
    }
    return out;
  }

  /** The orders of a list with VAT inside their prices, and Shopify's own tax of them as it is now (shipping included). `unread`: orders Shopify said nothing of. */
  async vatInPrices(storeId: string, orderIds: string[]): Promise<{ orders: number; amount: number; unread: number }> {
    let orders = 0;
    let unread = 0;
    let amount = 0;
    for (let i = 0; i < orderIds.length; i += ORDER_PAGE) {
      const page = { storeId, id: { in: orderIds.slice(i, i + ORDER_PAGE) } };
      const [{ _count, _sum }, notSaid] = await Promise.all([
        prisma.order.aggregate({ where: { ...page, taxesIncluded: true, currentTotalTaxAmount: { gt: 0 } }, _count: { _all: true }, _sum: { currentTotalTaxAmount: true } }),
        prisma.order.count({ where: { ...page, OR: [{ taxesIncluded: null }, { taxesIncluded: true, currentTotalTaxAmount: null }] } }),
      ]);
      orders += _count._all;
      unread += notSaid;
      amount += Number(_sum.currentTotalTaxAmount ?? 0);
    }
    return { orders, amount: Math.round(amount * 100) / 100, unread };
  }

  /** Orders placed in a range, before an instant: not tests, not cancelled. */
  async orderIdsBefore(storeId: string, from: Date, to: Date, before: Date): Promise<string[]> {
    return (await prisma.order.findMany({ where: { storeId, isTest: false, cancelledAt: null, AND: [{ shopifyCreatedAt: { gte: from, lte: to } }, { shopifyCreatedAt: { lt: before } }] }, select: { id: true } })).map((row) => row.id);
  }

  /** When the oldest of these orders was placed. */
  async oldestOrderAt(storeId: string, orderIds: string[]): Promise<Date | null> {
    let oldest: Date | null = null;
    for (let i = 0; i < orderIds.length; i += ORDER_PAGE) {
      const { _min } = await prisma.order.aggregate({ where: { storeId, id: { in: orderIds.slice(i, i + ORDER_PAGE) } }, _min: { shopifyCreatedAt: true } });
      if (_min.shopifyCreatedAt && (oldest === null || _min.shopifyCreatedAt < oldest)) oldest = _min.shopifyCreatedAt;
    }
    return oldest;
  }

  /** Order names, as Shopify shows them. */
  async orderNames(storeId: string, orderIds: string[]) {
    const names = new Map<string, string>();
    for (let i = 0; i < orderIds.length; i += ORDER_PAGE)
      for (const row of await prisma.order.findMany({ where: { storeId, id: { in: orderIds.slice(i, i + ORDER_PAGE) } }, select: { id: true, name: true } })) names.set(row.id, row.name);
    return names;
  }

  /** The store's live courier connection, if any. Its creation date is the switch date from Assumed to courier-confirmed. */
  courierConnection(storeId: string) {
    return prisma.courierConnection.findFirst({
      where: { storeId, provider: 'BOSTA', status: { in: ['ACTIVE', 'REAUTH_REQUIRED'] } },
      select: { createdAt: true },
    });
  }

  /** Bosta shipments closed in the instant window: delivered (cash collected) or returned (fees only), with what Bosta keeps, VAT included. For the money flow. */
  async courierCash(storeId: string, from: Date, to: Date) {
    const rows = await prisma.courierShipment.findMany({
      where: { storeId, provider: 'BOSTA', status: { in: ['DELIVERED', 'RETURNED'] }, statusOccurredAt: { gte: from, lte: to } },
      select: { status: true, kind: true, codAmount: true, shippingFeeAmount: true, codFeeAmount: true, currencyCode: true, statusOccurredAt: true, connection: { select: { feeVat: true, feeVatPercent: true } }, linkedOrder: { select: parcelOrderSelect } },
    });
    return rows.map((r) => ({
      status: r.status as 'DELIVERED' | 'RETURNED',
      at: r.statusOccurredAt,
      codAmount: parcelCash({ kind: r.kind, codAmount: r.codAmount === null ? null : Number(r.codAmount), payment: parcelPayment(r.linkedOrder) }),
      shippingFee: courierKeeps(r.shippingFeeAmount, r.connection),
      codFee: courierKeeps(r.codFeeAmount, r.connection),
      currencyCode: r.currencyCode,
    }));
  }

  /**
   * The parcels that came back in the window without being delivered, with the cash the courier would have collected and the instant they
   * came back. One row per trip back: with Bosta the way back can be a parcel of its own, and then the cash is on the first one. A return the
   * customer asked for is not here, its cash was collected.
   */
  async courierNotCollected(storeId: string, from: Date, to: Date) {
    const rows = await prisma.courierShipment.findMany({
      where: {
        storeId, provider: 'BOSTA', status: 'RETURNED', successorShipmentId: null, statusOccurredAt: { gte: from, lte: to },
        kind: { notIn: ['CUSTOMER_RETURN', 'CASH_COLLECTION'] }, events: { none: { status: 'DELIVERED' } },
      },
      select: {
        kind: true, codAmount: true, currencyCode: true, statusOccurredAt: true,
        linkedOrder: { select: { ...parcelOrderSelect, courierShipments: { where: { successorShipmentId: null, kind: { in: ['FORWARD', 'EXCHANGE', 'UNKNOWN'] } }, select: { status: true, codAmount: true } } } },
      },
    });
    return rows.flatMap((r) => {
      const outbound = r.linkedOrder?.courierShipments ?? [];
      // Both parcels say they came back: the first one is in this list already.
      if (r.statusOccurredAt === null || (r.kind === 'RETURN_TO_SENDER' && outbound.some((s) => s.status === 'RETURNED'))) return [];
      const outboundCod = outbound.filter((s) => s.status !== 'DELIVERED' && s.status !== 'CANCELLED').map((s) => (s.codAmount === null ? null : Number(s.codAmount)));
      return [{ codAmount: parcelCash({ kind: r.kind, codAmount: r.codAmount === null ? null : Number(r.codAmount), payment: parcelPayment(r.linkedOrder), outboundCod }), currencyCode: r.currencyCode, at: r.statusOccurredAt }];
    });
  }

  /** Card payments the gateways report as paid in the instant window, and whether any gateway is connected. For the money flow. */
  async gatewayCash(storeId: string, from: Date, to: Date) {
    const [connections, rows] = await Promise.all([
      prisma.paymentGatewayConnection.count({ where: { storeId, status: { not: 'DISCONNECTED' } } }),
      prisma.paymentGatewayTransaction.findMany({
        // Matched to a Shopify order only: a payment nobody can tie to an order (a test, another business) is not the merchant's money.
        where: { storeId, status: { in: ['PAID', 'REFUNDED'] }, matchStatus: 'MATCHED', occurredAt: { gte: from, lte: to } },
        select: { status: true, amount: true, feeAmount: true, currencyCode: true },
      }),
    ]);
    return {
      connected: connections > 0,
      rows: rows.map((r) => ({ status: r.status as 'PAID' | 'REFUNDED', amount: r.amount === null ? null : Number(r.amount), fee: r.feeAmount === null ? null : Number(r.feeAmount), currencyCode: r.currencyCode })),
    };
  }

  /**
   * Orders created in the instant window, with the refund total Shopify has reported. Read in pages: one query for a
   * whole year made Prisma send every order id back for the refunds and shipments, and it failed outright (stack
   * overflow) on a store with about 100,000 orders in the window (AHM-229 load test).
   */
  async orders(storeId: string, from: Date, to: Date) {
    const rows: OrderPageRow[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page: OrderPageRow[] = await this.ordersPage(storeId, from, to, cursor);
      rows.push(...page);
      if (page.length < ORDER_PAGE) break;
      cursor = page[page.length - 1]!.id;
    }
    return rows.map(({ id: _id, ...row }) => row);
  }

  private async ordersPage(storeId: string, from: Date, to: Date, cursor: string | undefined) {
    const rows = await prisma.order.findMany({
      where: { storeId, shopifyCreatedAt: { gte: from, lte: to } },
      take: ORDER_PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        shopifyOrderId: true,
        shopifyCreatedAt: true,
        cancelledAt: true,
        isTest: true,
        isB2B: true,
        displayFinancialStatus: true,
        displayFulfillmentStatus: true,
        currencyCode: true,
        currentTotalAmount: true,
        refunds: { select: { totalRefunded: true } },
        courierShipments: {
          select: {
            kind: true,
            status: true,
            statusOccurredAt: true,
            successorShipmentId: true,
            events: { where: { status: 'DELIVERED' }, select: { occurredAt: true }, orderBy: { occurredAt: 'desc' }, take: 1 },
          },
        },
      },
      orderBy: [{ shopifyCreatedAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      shopifyOrderId: row.shopifyOrderId,
      shopifyCreatedAt: row.shopifyCreatedAt,
      cancelledAt: row.cancelledAt,
      isTest: row.isTest,
      isB2B: row.isB2B,
      displayFinancialStatus: row.displayFinancialStatus,
      displayFulfillmentStatus: row.displayFulfillmentStatus,
      currencyCode: row.currencyCode,
      total: row.currentTotalAmount === null ? null : Number(row.currentTotalAmount),
      refundTotals: row.refunds.map((r) =>
        r.totalRefunded === null ? null : Number(r.totalRefunded),
      ),
      shipments: row.courierShipments.map((s) => ({
        kind: s.kind,
        status: s.status,
        statusOccurredAt: s.statusOccurredAt,
        successorShipmentId: s.successorShipmentId,
        everDelivered: s.events.length > 0,
        deliveredAt: s.events[0]?.occurredAt ?? null,
      })),
    }));
  }
}
