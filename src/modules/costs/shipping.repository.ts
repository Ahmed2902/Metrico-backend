import type { CountedOrderWhere } from '../../lib/closed-parcels.js';
import { prisma } from '../../lib/prisma.js';
import { COURIER_PROFIT, featureFlagService, lineRuleOf, type LineRule } from '../feature-flags/index.js';
import { orderTaxSelect, shippingWithoutTax } from '../shopify/index.js';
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

/** With the store's tax rule, `currentShippingAmount` is what the customer paid for shipping without its tax. Null when that tax is not read. */
const orderSelect = (rule: { withoutTax: boolean }) => ({
  id: true,
  shopifyCreatedAt: true,
  currencyCode: true,
  currentShippingAmount: true,
  region: { select: { regionKey: true } },
  ...orderTaxSelect(rule),
  currentShippingTaxAmount: rule.withoutTax,
}) as const;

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

  /** Since when the courier's own fees are the shipping cost unless the merchant chose otherwise: the day it was connected. Null without a courier. */
  async courierFeesSince(storeId: string): Promise<Date | null> {
    if (!(await featureFlagService.isEnabled(storeId, COURIER_PROFIT))) return null;
    const row = await prisma.courierConnection.findFirst({ where: { storeId, status: { in: ['ACTIVE', 'REAUTH_REQUIRED'] } }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } });
    return row?.createdAt ?? null;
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

  /** Read once for a report of several pages. */
  lineRule(storeId: string) {
    return lineRuleOf(storeId);
  }

  async order(storeId: string, orderId: string) {
    const rule = await lineRuleOf(storeId);
    const order = await prisma.order.findFirst({ where: { id: orderId, storeId }, select: orderSelect(rule) });
    return order && rule.withoutTax ? { ...order, currentShippingAmount: shippingWithoutTax(order) } : order;
  }

  async orders(storeId: string, from: Date, to: Date, take: number, afterId: string | undefined, rule: LineRule, counted: CountedOrderWhere = { cancelledAt: null }) {
    const orders = await prisma.order.findMany({
      where: { storeId, shopifyCreatedAt: { gte: from, lte: to }, isTest: { not: true }, ...counted },
      orderBy: { id: 'asc' },
      take,
      ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
      select: orderSelect(rule),
    });
    return rule.withoutTax ? orders.map((order) => ({ ...order, currentShippingAmount: shippingWithoutTax(order) })) : orders;
  }
}

export type ShippingOrderRow = NonNullable<Awaited<ReturnType<ShippingCostRepository['order']>>>;
export const chargedOf = (row: ShippingOrderRow) => (row.currentShippingAmount === null ? null : num(row.currentShippingAmount));
