import type { CountedOrderWhere } from '../../lib/closed-parcels.js';
import { prisma } from '../../lib/prisma.js';
import type { ActualFeeRecord } from './payment-fee.schema.js';
import type { FeeRuleRow, GatewayFeeRow } from './payment-fee-resolver.js';

const num = (value: { toString(): string }) => Number(value.toString());

type RuleRecord = Awaited<ReturnType<typeof prisma.paymentFeeRule.findMany>>[number];
export const toRuleRow = (row: RuleRecord): FeeRuleRow & { id: string; createdAt: Date; createdByUserId: string | null } => ({
  id: row.id,
  gatewayKey: row.gatewayKey,
  displayName: row.displayName,
  version: row.version,
  percent: num(row.percent),
  fixedAmount: num(row.fixedAmount),
  currencyCode: row.currencyCode,
  effectiveFrom: row.effectiveFrom,
  effectiveUntil: row.effectiveUntil,
  createdAt: row.createdAt,
  createdByUserId: row.createdByUserId,
});

const orderSelect = {
  id: true,
  shopifyCreatedAt: true,
  currencyCode: true,
  currentTotalAmount: true,
  paymentGateways: { select: { gatewayKey: true, gatewayName: true, amount: true } },
  paymentFeesActual: { select: { sourceId: true, feeAmount: true, currencyCode: true, occurredAt: true } },
  refunds: { select: { totalRefunded: true } },
} as const;

export class PaymentFeeRepository {
  storeInfo(storeId: string) {
    return prisma.store.findUnique({
      where: { id: storeId },
      select: { currencyCode: true, ianaTimezone: true, shopifyConnection: { select: { scopes: true } } },
    });
  }

  async rules(storeId: string) {
    return (await prisma.paymentFeeRule.findMany({ where: { storeId }, orderBy: [{ gatewayKey: 'asc' }, { version: 'asc' }] })).map(toRuleRow);
  }

  async ruleHistory(storeId: string, gatewayKey: string) {
    return (await prisma.paymentFeeRule.findMany({ where: { storeId, gatewayKey }, orderBy: { version: 'asc' } })).map(toRuleRow);
  }

  async appendRule(
    storeId: string,
    data: { gatewayKey: string; displayName: string; percent: number; fixedAmount: number; currencyCode: string; effectiveFrom: Date; createdByUserId: string | null; version: number },
    closeId: string | null,
  ) {
    return prisma.$transaction(async (tx) => {
      if (closeId) await tx.paymentFeeRule.update({ where: { id: closeId }, data: { effectiveUntil: data.effectiveFrom } });
      return toRuleRow(await tx.paymentFeeRule.create({ data: { storeId, ...data } }));
    });
  }

  async endRule(id: string, effectiveUntil: Date) {
    return toRuleRow(await prisma.paymentFeeRule.update({ where: { id }, data: { effectiveUntil } }));
  }

  order(storeId: string, orderId: string) {
    return prisma.order.findFirst({ where: { id: orderId, storeId }, select: orderSelect });
  }

  orders(storeId: string, from: Date, to: Date, take: number, afterId?: string, counted: CountedOrderWhere = { cancelledAt: null }) {
    return prisma.order.findMany({
      where: { storeId, shopifyCreatedAt: { gte: from, lte: to }, isTest: { not: true }, ...counted },
      orderBy: { id: 'asc' },
      take,
      ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
      select: orderSelect,
    });
  }

  /** Paid Paymob and Kashier transactions matched to these orders, with the fee each gateway reported (AHM-269), without its VAT when the business gets that back. */
  async gatewayFeesByOrder(storeId: string, orderIds: string[]): Promise<Map<string, GatewayFeeRow[]>> {
    const byOrder = new Map<string, GatewayFeeRow[]>();
    if (orderIds.length === 0) return byOrder;
    const rows = await prisma.paymentGatewayTransaction.findMany({
      where: { storeId, orderId: { in: orderIds }, status: 'PAID', matchStatus: 'MATCHED' },
      select: { orderId: true, provider: true, feeAmount: true, feeVatAmount: true, currencyCode: true, store: { select: { getsVatBack: true } } },
    });
    for (const r of rows) {
      const list = byOrder.get(r.orderId!) ?? [];
      list.push({ provider: r.provider, fee: r.feeAmount === null ? null : r.store.getsVatBack && r.feeVatAmount !== null ? num(r.feeAmount.minus(r.feeVatAmount)) : num(r.feeAmount), currencyCode: r.currencyCode });
      byOrder.set(r.orderId!, list);
    }
    return byOrder;
  }

  /** Gateways seen on orders in a window, with the number of orders each carried. */
  async gatewayCounts(storeId: string, from: Date, to: Date) {
    const rows = await prisma.orderPaymentGateway.groupBy({
      by: ['gatewayKey'],
      where: { storeId, order: { shopifyCreatedAt: { gte: from, lte: to }, isTest: { not: true } } },
      _count: { _all: true },
      _sum: { amount: true },
    });
    // Orders whose gateway amount is unknown are counted apart: they never add 0 to the method's total.
    const unknown = await prisma.orderPaymentGateway.groupBy({
      by: ['gatewayKey'],
      where: { storeId, amount: null, order: { shopifyCreatedAt: { gte: from, lte: to }, isTest: { not: true } } },
      _count: { _all: true },
    });
    const unknownOf = new Map(unknown.map((u) => [u.gatewayKey, u._count._all]));
    const names = await prisma.orderPaymentGateway.findMany({
      where: { storeId, gatewayKey: { in: rows.map((r) => r.gatewayKey) } },
      distinct: ['gatewayKey'],
      select: { gatewayKey: true, gatewayName: true },
    });
    const nameOf = new Map(names.map((n) => [n.gatewayKey, n.gatewayName]));
    return rows.map((r) => {
      const orders = r._count._all;
      const unknownAmountOrders = unknownOf.get(r.gatewayKey) ?? 0;
      const knownAmount = r._sum.amount === null ? 0 : Number(r._sum.amount);
      return {
        gatewayKey: r.gatewayKey,
        gatewayName: nameOf.get(r.gatewayKey) ?? r.gatewayKey,
        orders,
        // Null when no order of this method has a known amount; otherwise the known total, with the unknown count beside it.
        amount: unknownAmountOrders === orders ? null : Math.round(knownAmount * 100) / 100,
        unknownAmountOrders,
      };
    });
  }

  // --- ingestion (called by a Shopify sync, never by an HTTP route) ------------------------------------------------

  orderBelongsToStore(storeId: string, orderId: string) {
    return prisma.order.count({ where: { id: orderId, storeId } }).then((n) => n > 0);
  }

  async replaceOrderGateways(storeId: string, orderId: string, gateways: Array<{ gatewayKey: string; gatewayName: string; amount: number | null }>) {
    await prisma.$transaction([
      prisma.orderPaymentGateway.deleteMany({ where: { storeId, orderId } }),
      prisma.orderPaymentGateway.createMany({ data: gateways.map((g) => ({ storeId, orderId, ...g })) }),
    ]);
  }

  async upsertActualFee(storeId: string, record: ActualFeeRecord) {
    await prisma.paymentFeeActual.upsert({
      where: { storeId_source_sourceId: { storeId, source: 'SHOPIFY_PAYMENTS', sourceId: record.sourceId } },
      create: { storeId, orderId: record.orderId, sourceId: record.sourceId, feeAmount: record.feeAmount, currencyCode: record.currencyCode, occurredAt: record.occurredAt },
      update: { feeAmount: record.feeAmount, currencyCode: record.currencyCode, occurredAt: record.occurredAt },
    });
  }
}

export type PaymentFeeOrderRow = NonNullable<Awaited<ReturnType<PaymentFeeRepository['order']>>>;
