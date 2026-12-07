import { prisma } from '../../lib/prisma.js';
import type { ShippingSettingRow } from './shipping-resolver.js';

const num = (value: { toString(): string }) => Number(value.toString());

type SettingWithRates = Awaited<ReturnType<typeof loadSettings>>[number];
const loadSettings = (storeId: string) =>
  prisma.shippingCostSetting.findMany({ where: { storeId }, include: { rates: true }, orderBy: { effectiveFrom: 'asc' } });

const toRow = (row: SettingWithRates): ShippingSettingRow & { createdAt: Date; createdByUserId: string | null } => ({
  id: row.id,
  source: row.source,
  defaultAmount: row.defaultAmount === null ? null : num(row.defaultAmount),
  currencyCode: row.currencyCode,
  effectiveFrom: row.effectiveFrom,
  effectiveUntil: row.effectiveUntil,
  rates: Object.fromEntries(row.rates.map((r) => [r.regionKey, num(r.amount)])),
  createdAt: row.createdAt,
  createdByUserId: row.createdByUserId,
});

const orderSelect = {
  id: true,
  shopifyCreatedAt: true,
  currencyCode: true,
  currentShippingAmount: true,
  region: { select: { regionKey: true } },
} as const;

export class ShippingCostRepository {
  storeCurrency(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
  }

  async settings(storeId: string) {
    return (await loadSettings(storeId)).map(toRow);
  }

  /** A courier is available when this store has an active connection to one. */
  async hasActiveCourier(storeId: string): Promise<boolean> {
    return (await prisma.courierConnection.count({ where: { storeId, status: 'ACTIVE' } })) > 0;
  }

  /** Closes the setting in force and adds the next, together. */
  async append(
    storeId: string,
    data: {
      source: ShippingSettingRow['source'];
      defaultAmount: number | null;
      currencyCode: string | null;
      effectiveFrom: Date;
      createdByUserId: string | null;
      rates: Array<{ regionKey: string; amount: number }>;
    },
    closeId: string | null,
  ) {
    return prisma.$transaction(async (tx) => {
      if (closeId) await tx.shippingCostSetting.update({ where: { id: closeId }, data: { effectiveUntil: data.effectiveFrom } });
      const created = await tx.shippingCostSetting.create({
        data: {
          storeId,
          source: data.source,
          defaultAmount: data.defaultAmount,
          currencyCode: data.currencyCode,
          effectiveFrom: data.effectiveFrom,
          createdByUserId: data.createdByUserId,
          rates: { create: data.rates },
        },
        include: { rates: true },
      });
      return toRow(created);
    });
  }

  order(storeId: string, orderId: string) {
    return prisma.order.findFirst({ where: { id: orderId, storeId }, select: orderSelect });
  }

  orders(storeId: string, from: Date, to: Date, take: number, afterId?: string) {
    return prisma.order.findMany({
      where: { storeId, shopifyCreatedAt: { gte: from, lte: to }, isTest: { not: true }, cancelledAt: null },
      orderBy: { id: 'asc' },
      take,
      ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
      select: orderSelect,
    });
  }
}

export type ShippingOrderRow = NonNullable<Awaited<ReturnType<ShippingCostRepository['order']>>>;
export const chargedOf = (row: ShippingOrderRow) => (row.currentShippingAmount === null ? null : num(row.currentShippingAmount));
