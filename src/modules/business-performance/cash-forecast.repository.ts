import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { courierKeeps } from './courier-keeps.js';
import { isCodGateway } from '../costs/index.js';
import type { OwedOrderRow } from './who-owes-what.js';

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

  orders(storeId: string, currency: string, from: Date, to: Date): Promise<{ rows: OwedOrderRow[]; truncated: boolean }> {
    return this.every({ storeId, currencyCode: currency, isTest: false, cancelledAt: null, shopifyCreatedAt: { gte: from, lte: to } });
  }

  /**
   * Orders with one of these payment states, however old, but for cash on delivery and orders without any gateway (company orders
   * stay). In a cash on delivery store nearly every order stays pending in Shopify, so those must not be read at all.
   */
  async notPaid(storeId: string, currency: string, states: string[]): Promise<{ rows: OwedOrderRow[]; truncated: boolean }> {
    const keys = await prisma.orderPaymentGateway.groupBy({ by: ['gatewayKey'], where: { storeId } });
    const cod = keys.map((row) => row.gatewayKey).filter(isCodGateway);
    return this.every({
      storeId, currencyCode: currency, isTest: false, cancelledAt: null, displayFinancialStatus: { in: states },
      paymentGateways: { none: { gatewayKey: { in: cod } } },
      OR: [{ isB2B: true }, { paymentGateways: { some: {} } }],
    });
  }

  private async every(where: Prisma.OrderWhereInput): Promise<{ rows: OwedOrderRow[]; truncated: boolean }> {
    const rows: OwedOrderRow[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await this.ordersPage(where, cursor);
      rows.push(...page);
      if (page.length < PAGE) return { rows, truncated: false };
      if (rows.length >= CASH_ORDER_LIMIT) return { rows, truncated: true };
      cursor = page[page.length - 1]!.orderId;
    }
  }

  private async ordersPage(where: Prisma.OrderWhereInput, cursor: string | undefined): Promise<OwedOrderRow[]> {
    const rows = await prisma.order.findMany({
      where,
      orderBy: [{ shopifyCreatedAt: 'asc' }, { id: 'asc' }],
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        name: true,
        isB2B: true,
        shopifyCreatedAt: true,
        displayFinancialStatus: true,
        currentTotalAmount: true,
        paymentGateways: { select: { gatewayKey: true, gatewayName: true } },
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
            connection: { select: { feeVat: true, feeVatPercent: true } },
            shippingFeeAmount: true,
            codFeeAmount: true,
            events: { where: { status: 'DELIVERED' }, select: { occurredAt: true }, orderBy: { occurredAt: 'desc' }, take: 1 },
          },
        },
      },
    });
    return rows.map((row) => ({
      orderId: row.id,
      name: row.name,
      isB2B: row.isB2B,
      createdAt: row.shopifyCreatedAt,
      financialStatus: row.displayFinancialStatus,
      total: num(row.currentTotalAmount),
      refunds: row.refunds.flatMap((r) => r.transactions.map((t) => ({ amount: num(t.amount), currency: t.currencyCode }))),
      gatewayKeys: row.paymentGateways.map((g) => g.gatewayKey),
      gatewayNames: Object.fromEntries(row.paymentGateways.map((g) => [g.gatewayKey, g.gatewayName])),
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
        shippingFee: courierKeeps(s.shippingFeeAmount, s.connection),
        codFee: courierKeeps(s.codFeeAmount, s.connection),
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
