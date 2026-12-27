/**
 * Shipping cost per order (AHM-180, 04.2). Pure: no database, no clock.
 *
 * Each store picks one source of truth for shipping cost, effective-dated:
 *  - SHOPIFY_SHIPPING_CHARGE: what the customer paid for shipping is treated as the cost (profit/loss is zero).
 *  - MERCHANT_RULE: a flat amount per order, or a per-region table with a default (a region without its own rate, or an
 *    unknown region, uses the default and the label says so).
 *  - COURIER: the courier's own delivery fee on the shipments linked to the order (AHM-211). No linked shipment, or a
 *    fee the courier has not reported, is Unknown, never zero and never the customer's charge.
 *
 * Without a choice, an order placed since a courier was connected costs what the courier charged for it (REV-16,
 * docs/COURIER_PROFIT.md). So does one under a choice made before the courier: it was made when there was nothing better. A
 * choice made after it wins.
 *
 * The order picks its source by the order's creation time, so a switch never changes earlier orders. No currency
 * conversion: a rule in another currency than the order is Unknown.
 */
import { activeAt } from './cost-resolver.js';
import { courierLabel, resolveCourierShippingFee, type CourierFeeShipment, type CourierFeeUnknownReason } from './courier-fee-resolver.js';

export type ShippingSource = 'COURIER' | 'SHOPIFY_SHIPPING_CHARGE' | 'MERCHANT_RULE';
export type ShippingUnknownReason = 'NO_CHARGE_DATA' | 'CURRENCY_MISMATCH' | 'NO_RULE_AMOUNT' | CourierFeeUnknownReason;

export interface ShippingSettingRow {
  id: string;
  source: ShippingSource;
  defaultAmount: number | null;
  currencyCode: string | null;
  effectiveFrom: Date;
  effectiveUntil: Date | null;
  /** Region key (`EG-C`) to cost. */
  rates: Record<string, number>;
}

export interface ShippingOrderInput {
  orderId: string;
  createdAt: Date;
  currencyCode: string;
  /** What the customer paid for shipping (Shopify's current shipping amount), null when Shopify did not say. */
  charged: number | null;
  /** The matched governorate key, or null when the region is unknown or was not synced. */
  regionKey: string | null;
  regionName: string | null;
  /** The shipments linked to the order. Only read when the order's source is COURIER. */
  courierShipments?: CourierFeeShipment[];
}

export interface ResolvedShipping {
  orderId: string;
  source: ShippingSource;
  /** True when the store has not chosen a source yet and the default applies. */
  isDefault: boolean;
  sourceLabel: string;
  charged: number | null;
  cost: number | null;
  /** Charged minus cost: negative is a shipping loss. Null when either side is unknown. */
  profitLoss: number | null;
  status: 'KNOWN' | 'UNKNOWN';
  reason: ShippingUnknownReason | null;
  /** MERCHANT_RULE only: true when the default rate was used instead of a region rate. */
  usedDefaultRate: boolean;
  regionKey: string | null;
}

export const DEFAULT_SHIPPING_SOURCE: ShippingSource = 'SHOPIFY_SHIPPING_CHARGE';

const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

/** The setting in force at an instant, or null when the store never chose one for that time. */
export function settingAt(settings: ShippingSettingRow[], at: Date): ShippingSettingRow | null {
  let best: ShippingSettingRow | null = null;
  for (const row of settings) {
    if (!activeAt(row, at)) continue;
    if (!best || row.effectiveFrom.getTime() > best.effectiveFrom.getTime()) best = row;
  }
  return best;
}

/** The source of an order placed at an instant, and the merchant's setting behind it. `courierSince`: when a courier was connected, null without one. */
export function shippingSourceAt(settings: ShippingSettingRow[], at: Date, courierSince: Date | null = null): { source: ShippingSource; setting: ShippingSettingRow | null } {
  const setting = settingAt(settings, at);
  if (courierSince !== null && at.getTime() >= courierSince.getTime() && (setting === null || (setting.source !== 'COURIER' && setting.effectiveFrom.getTime() < courierSince.getTime()))) return { source: 'COURIER', setting: null };
  return { source: setting?.source ?? DEFAULT_SHIPPING_SOURCE, setting };
}

export function resolveOrderShipping(order: ShippingOrderInput, settings: ShippingSettingRow[], courierSince: Date | null = null): ResolvedShipping {
  const { source, setting } = shippingSourceAt(settings, order.createdAt, courierSince);
  const isDefault = setting === null;
  const base = {
    orderId: order.orderId,
    source,
    isDefault,
    charged: order.charged,
    usedDefaultRate: false,
    regionKey: order.regionKey,
  };
  const unknown = (sourceLabel: string, reason: ShippingUnknownReason, extra: Partial<ResolvedShipping> = {}): ResolvedShipping => ({
    ...base,
    sourceLabel,
    cost: null,
    profitLoss: null,
    status: 'UNKNOWN',
    reason,
    ...extra,
  });

  if (source === 'COURIER') {
    const fee = resolveCourierShippingFee(order.currencyCode, order.courierShipments ?? []);
    const label = `Courier fees (${courierLabel(fee.provider)})`;
    if (fee.status !== 'KNOWN' || fee.amount === null) return unknown(label, fee.reason ?? 'NO_LINKED_SHIPMENT');
    return { ...base, sourceLabel: label, cost: fee.amount, profitLoss: order.charged === null ? null : round(order.charged - fee.amount), status: 'KNOWN', reason: order.charged === null ? 'NO_CHARGE_DATA' : null };
  }

  if (source === 'SHOPIFY_SHIPPING_CHARGE') {
    const label = isDefault ? 'Shopify shipping charge (default, not confirmed)' : 'Shopify shipping charge';
    if (order.charged === null) return unknown(label, 'NO_CHARGE_DATA');
    return { ...base, sourceLabel: label, cost: order.charged, profitLoss: 0, status: 'KNOWN', reason: null };
  }

  // MERCHANT_RULE
  const rule = setting!;
  if (rule.currencyCode && rule.currencyCode !== order.currencyCode) {
    return unknown('Merchant rule (different currency)', 'CURRENCY_MISMATCH');
  }
  const regionRate = order.regionKey ? rule.rates[order.regionKey] : undefined;
  let cost: number | null;
  let usedDefaultRate = false;
  let label: string;
  if (regionRate !== undefined) {
    cost = regionRate;
    label = `Merchant rule: ${order.regionName ?? order.regionKey}`;
  } else {
    cost = rule.defaultAmount;
    usedDefaultRate = Object.keys(rule.rates).length > 0;
    if (!usedDefaultRate) label = 'Merchant rule: flat rate';
    else if (order.regionKey) label = `Merchant rule: default rate (no rate set for ${order.regionName ?? order.regionKey})`;
    else label = 'Merchant rule: default rate (region unknown)';
  }
  if (cost === null) return unknown(label, 'NO_RULE_AMOUNT', { usedDefaultRate });
  return {
    ...base,
    sourceLabel: label,
    cost: round(cost),
    profitLoss: order.charged === null ? null : round(order.charged - cost),
    status: 'KNOWN',
    reason: order.charged === null ? 'NO_CHARGE_DATA' : null,
    usedDefaultRate,
  };
}

/** Totals over many orders. Unknown orders are counted, never added as zero. */
export function summariseShipping(orders: ResolvedShipping[]) {
  let charged = 0;
  let cost = 0;
  let profitLoss = 0;
  let known = 0;
  let loss = 0;
  let lossOrders = 0;
  const bySource: Record<string, number> = {};
  const unknownByReason: Record<string, number> = {};
  for (const o of orders) {
    bySource[o.source] = (bySource[o.source] ?? 0) + 1;
    if (o.status === 'UNKNOWN' && o.reason) unknownByReason[o.reason] = (unknownByReason[o.reason] ?? 0) + 1;
    if (o.charged !== null) charged += o.charged;
    if (o.status === 'KNOWN' && o.cost !== null) {
      known += 1;
      cost += o.cost;
      if (o.profitLoss !== null) {
        profitLoss += o.profitLoss;
        if (o.profitLoss < 0) {
          loss += o.profitLoss;
          lossOrders += 1;
        }
      }
    }
  }
  return {
    orders: orders.length,
    knownOrders: known,
    unknownOrders: orders.length - known,
    charged: round(charged),
    knownCost: round(cost),
    /** Null when any order's cost is unknown: the total would understate. Use knownCost with the coverage. */
    totalCost: known === orders.length ? round(cost) : null,
    profitLoss: round(profitLoss),
    shippingLoss: round(loss),
    lossOrders,
    bySource,
    /** Orders whose cost is Unknown, by why. Feeds the Data quality items. */
    unknownByReason,
  };
}
