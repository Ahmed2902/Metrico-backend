/**
 * What moved ROAS between two periods (AHM-306).
 *
 * ROAS = purchaseValue / spend = (1000 / CPM) × click rate × click-to-purchase rate × order value, where
 *   click rate = clicks / impressions, click-to-purchase = purchases / clicks, order value = purchaseValue / purchases.
 * Taking logs turns the product into a sum, so each factor's share of ln(ROAS now / ROAS before) adds up to 100%.
 * When factors pull against each other the shares grow without bound (+800% and -700%), so `effectPercent`, what a factor would have done
 * alone, is the one to show; and a ROAS that barely moved is said to be unchanged instead of being split.
 * A factor the platform does not report, or a period with no spend, is never 0: the result says why there is no split.
 */
export type RoasDriverKey = 'cpm' | 'clickRate' | 'clickToPurchase' | 'orderValue';

export interface RoasDriver {
  key: RoasDriverKey;
  /** Factor value in each period (CPM is shown as money per 1000 impressions, the others as ratios). */
  current: number;
  previous: number;
  /** Signed contribution to the ROAS change, in ROAS points (adds up to roasChange). */
  contribution: number;
  /** Share of the total change, in percent. Adds up to 100 (within rounding). Negative when it worked against the move. */
  sharePercent: number;
  /** How much this factor alone would have changed ROAS, in percent: -20 when it would have taken a fifth off. Never below -100. */
  effectPercent: number;
}

/** ROAS is not split when it moved less than this share of what it was: that is ordinary noise, not something with a cause. */
export const ROAS_CHANGE_WORTH_SPLITTING = 0.03;
type RoasUnchanged = { status: 'NOTHING_TO_COMPARE'; reason: 'NO_CHANGE'; roas: { current: number; previous: number } };

export type RoasDriversResult =
  | { status: 'OK'; roas: { current: number; previous: number }; roasChange: number; drivers: RoasDriver[]; biggest: RoasDriverKey }
  | { status: 'NOTHING_TO_COMPARE'; reason: 'NO_PREVIOUS_SPEND' | 'NO_CURRENT_SPEND' }
  | RoasUnchanged
  | { status: 'NOT_AVAILABLE'; reason: 'PURCHASES_NOT_REPORTED' | 'NO_CLICKS' | 'NO_PURCHASES' };

/** What a platform reports for one period. Fields it does not report are null, never 0. */
export interface RoasInputs {
  sourceRows: number;
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  purchases: number | null;
  purchaseValue: number | null;
}

interface Factors {
  cpm: number;
  clickRate: number;
  clickToPurchase: number;
  orderValue: number;
  roas: number;
}

function factors(m: RoasInputs): Factors | 'PURCHASES_NOT_REPORTED' | 'NO_CLICKS' | 'NO_PURCHASES' {
  if (m.purchases === null || m.purchaseValue === null) return 'PURCHASES_NOT_REPORTED';
  if (m.spend === null || m.clicks === null || m.impressions === null || m.clicks <= 0 || m.impressions <= 0) return 'NO_CLICKS';
  if (m.purchases <= 0 || m.purchaseValue <= 0) return 'NO_PURCHASES';
  return {
    cpm: (m.spend / m.impressions) * 1000,
    clickRate: m.clicks / m.impressions,
    clickToPurchase: m.purchases / m.clicks,
    orderValue: m.purchaseValue / m.purchases,
    roas: m.purchaseValue / m.spend,
  };
}

export function roasDrivers(current: RoasInputs, previous: RoasInputs): RoasDriversResult {
  if (previous.sourceRows === 0 || (previous.spend ?? 0) <= 0) return { status: 'NOTHING_TO_COMPARE', reason: 'NO_PREVIOUS_SPEND' };
  if (current.sourceRows === 0 || (current.spend ?? 0) <= 0) return { status: 'NOTHING_TO_COMPARE', reason: 'NO_CURRENT_SPEND' };
  const now = factors(current);
  if (typeof now === 'string') return { status: 'NOT_AVAILABLE', reason: now };
  const before = factors(previous);
  if (typeof before === 'string') return { status: 'NOT_AVAILABLE', reason: before };

  return split(['cpm', 'clickRate', 'clickToPurchase', 'orderValue'], now, before);
}

/** Shares the change of a product of factors out over them. Cost per 1000 impressions is the one factor that works against ROAS. */
function split<K extends string>(keys: readonly K[], now: Record<K | 'roas', number>, before: Record<K | 'roas', number>) {
  const roas = { current: now.roas, previous: before.roas };
  const roasChange = now.roas - before.roas;
  if (Math.abs(roasChange) < before.roas * ROAS_CHANGE_WORTH_SPLITTING) return { status: 'NOTHING_TO_COMPARE' as const, reason: 'NO_CHANGE' as const, roas };
  const totalLog = Math.log(now.roas / before.roas);
  const drivers = keys.map((key) => {
    const effect = (key === 'cpm' ? -1 : 1) * Math.log(now[key] / before[key]);
    const share = effect / totalLog;
    return { key, current: now[key], previous: before[key], contribution: share * roasChange, sharePercent: share * 100, effectPercent: (Math.exp(effect) - 1) * 100 };
  });
  // The one that moved ROAS the way it went. One that pulled the other way, however strongly, is never "why it rose".
  const biggest = [...drivers].sort((a, b) => b.sharePercent - a.sharePercent)[0]!.key;
  return { status: 'OK' as const, roas, roasChange, drivers, biggest };
}

/**
 * The same split for ROAS on delivered orders (courier stores): the platform gives spend, impressions and clicks; Shopify orders the
 * pixel credits give the orders, items and value; the courier gives how much of that value was delivered.
 *
 *   delivered ROAS = (1000 / CPM) × click rate × click-to-order × items per order × value per item × delivered share of the value
 */
export type DeliveredRoasDriverKey = 'cpm' | 'clickRate' | 'clickToOrder' | 'itemsPerOrder' | 'itemValue' | 'orderValue' | 'deliveryRate';
export interface DeliveredRoasInputs {
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  /** Orders the pixel credits to the platform, their value and their items. Items are null when an order has no count. */
  orders: number | null;
  orderRevenue: number | null;
  items: number | null;
  deliveredRevenue: number | null;
}
export type DeliveredRoasDriversResult =
  | { status: 'OK'; roas: { current: number; previous: number }; roasChange: number; drivers: Array<Omit<RoasDriver, 'key'> & { key: DeliveredRoasDriverKey }>; biggest: DeliveredRoasDriverKey }
  | { status: 'NOTHING_TO_COMPARE'; reason: 'NO_PREVIOUS_SPEND' | 'NO_CURRENT_SPEND' }
  | RoasUnchanged
  | { status: 'NOT_AVAILABLE'; reason: 'NO_CLICKS' | 'NO_CREDITED_ORDERS' | 'NO_DELIVERED_ORDERS' };

export function deliveredRoasDrivers(current: DeliveredRoasInputs, previous: DeliveredRoasInputs): DeliveredRoasDriversResult {
  if ((previous.spend ?? 0) <= 0) return { status: 'NOTHING_TO_COMPARE', reason: 'NO_PREVIOUS_SPEND' };
  if ((current.spend ?? 0) <= 0) return { status: 'NOTHING_TO_COMPARE', reason: 'NO_CURRENT_SPEND' };
  const read = (m: DeliveredRoasInputs) => {
    if (!m.clicks || !m.impressions) return 'NO_CLICKS' as const;
    if (!m.orders || !m.orderRevenue) return 'NO_CREDITED_ORDERS' as const;
    if (!m.deliveredRevenue) return 'NO_DELIVERED_ORDERS' as const;
    const spend = m.spend!;
    const items = m.items ?? 0;
    return {
      cpm: (spend / m.impressions) * 1000,
      clickRate: m.clicks / m.impressions,
      clickToOrder: m.orders / m.clicks,
      itemsPerOrder: items / m.orders,
      itemValue: items > 0 ? m.orderRevenue / items : 0,
      orderValue: m.orderRevenue / m.orders,
      deliveryRate: m.deliveredRevenue / m.orderRevenue,
      roas: m.deliveredRevenue / spend,
    };
  };
  const now = read(current);
  if (typeof now === 'string') return { status: 'NOT_AVAILABLE', reason: now };
  const before = read(previous);
  if (typeof before === 'string') return { status: 'NOT_AVAILABLE', reason: before };
  // Order value is split into items and value per item only when both periods have the item count of every order.
  const basket: DeliveredRoasDriverKey[] = now.itemsPerOrder > 0 && before.itemsPerOrder > 0 ? ['itemsPerOrder', 'itemValue'] : ['orderValue'];
  return split<DeliveredRoasDriverKey>(['cpm', 'clickRate', 'clickToOrder', ...basket, 'deliveryRate'], now, before);
}
