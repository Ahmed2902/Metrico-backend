import { prisma } from '../../lib/prisma.js';
import type { CashOrderRow } from './cash-orders.js';

const num = (value: { toString(): string } | null) => (value === null ? null : Number(value.toString()));

const PAGE = 1_000;
/** The most orders one forecast reads. A store beyond it is told its orders are too many, never shown a part as the whole. */
export const CASH_ORDER_LIMIT = 30_000;
/** Refund payments of one pace window. */
export const CASH_REFUND_LIMIT = 20_000;

/** What the cash forecast reads about orders. Real orders only: no test, no cancelled one, and in the store currency. */
export class CashForecastRepository {
  async firstOrderAt(storeId: string): Promise<Date | null> {
    const row = await prisma.order.findFirst({ where: { storeId, isTest: false }, orderBy: { shopifyCreatedAt: 'asc' }, select: { shopifyCreatedAt: true } });
    return row?.shopifyCreatedAt ?? null;
  }

  async orders(storeId: string, currency: string, from: Date, to: Date): Promise<{ rows: CashOrderRow[]; truncated: boolean }> {
    const rows: CashOrderRow[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await this.ordersPage(storeId, currency, from, to, cursor);
      rows.push(...page);
      if (page.length < PAGE) return { rows, truncated: false };
      if (rows.length >= CASH_ORDER_LIMIT) return { rows, truncated: true };
      cursor = page[page.length - 1]!.orderId;
    }
  }

  private async ordersPage(storeId: string, currency: string, from: Date, to: Date, cursor: string | undefined): Promise<CashOrderRow[]> {
    const rows = await prisma.order.findMany({
      where: { storeId, currencyCode: currency, isTest: false, cancelledAt: null, shopifyCreatedAt: { gte: from, lte: to } },
      orderBy: [{ shopifyCreatedAt: 'asc' }, { id: 'asc' }],
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        shopifyCreatedAt: true,
        displayFinancialStatus: true,
        currentTotalAmount: true,
        paymentGateways: { select: { gatewayKey: true } },
        refunds: { select: { transactions: { where: { status: 'SUCCESS' }, select: { amount: true, currencyCode: true } } } },
        courierShipments: {
          select: {
            id: true,
            provider: true,
            kind: true,
            status: true,
            statusOccurredAt: true,
            successorShipmentId: true,
            codAmount: true,
            currencyCode: true,
            shippingFeeAmount: true,
            codFeeAmount: true,
            events: { where: { status: 'DELIVERED' }, select: { occurredAt: true }, orderBy: { occurredAt: 'desc' }, take: 1 },
          },
        },
      },
    });
    return rows.map((row) => ({
      orderId: row.id,
      createdAt: row.shopifyCreatedAt,
      financialStatus: row.displayFinancialStatus,
      total: num(row.currentTotalAmount),
      refunds: row.refunds.flatMap((r) => r.transactions.map((t) => ({ amount: num(t.amount), currency: t.currencyCode }))),
      gatewayKeys: row.paymentGateways.map((g) => g.gatewayKey),
      shipments: row.courierShipments.map((s) => ({
        shipmentId: s.id,
        provider: s.provider,
        kind: s.kind,
        status: s.status,
        statusOccurredAt: s.statusOccurredAt,
        successorShipmentId: s.successorShipmentId,
        superseded: s.successorShipmentId !== null,
        everDelivered: s.events.length > 0,
        deliveredAt: s.events[0]?.occurredAt ?? null,
        codAmount: num(s.codAmount),
        currencyCode: s.currencyCode,
        shippingFee: num(s.shippingFeeAmount),
        codFee: num(s.codFeeAmount),
      })),
    }));
  }

  /** Orders a connected payment gateway reports as paid, matched by it to the order. */
  async paidThroughGateway(storeId: string, from: Date): Promise<Set<string>> {
    const rows = await prisma.paymentGatewayTransaction.findMany({
      where: { storeId, status: 'PAID', matchStatus: 'MATCHED', orderId: { not: null }, occurredAt: { gte: from } },
      distinct: ['orderId'],
      select: { orderId: true },
    });
    return new Set(rows.map((r) => r.orderId!));
  }

  /** Refund payments that went through in the window, on the same kind of orders. A payment without its own date uses Shopify's. */
  async refunds(storeId: string, currency: string, from: Date, to: Date) {
    const window = { gte: from, lte: to };
    const rows = await prisma.refundTransaction.findMany({
      where: {
        status: 'SUCCESS',
        OR: [{ processedAt: window }, { processedAt: null, shopifyCreatedAt: window }],
        refund: { order: { storeId, currencyCode: currency, isTest: false, cancelledAt: null } },
      },
      take: CASH_REFUND_LIMIT + 1,
      select: { amount: true, currencyCode: true, processedAt: true, shopifyCreatedAt: true },
    });
    return {
      truncated: rows.length > CASH_REFUND_LIMIT,
      rows: rows.map((r) => ({ amount: r.currencyCode === null || r.currencyCode === currency ? num(r.amount) : null, at: (r.processedAt ?? r.shopifyCreatedAt)! })),
    };
  }
}
