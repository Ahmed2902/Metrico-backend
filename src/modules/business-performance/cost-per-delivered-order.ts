import type { Measure } from './money-statement.js';

/**
 * Cost per delivered order (AHM-274, 13.6). Pure: no database, no clock.
 *
 *   cost per delivered order = (shipping + COD fees + packaging and other fulfilment costs + return loss) / delivered orders
 *
 * The same costs the Money statement adds up, divided by the orders that were delivered, so the parcels that came back
 * make the delivered ones dearer, which is the point. Every component is a `Measure`: a cost that could not be worked
 * out for some order makes the component, and the total, PARTIAL with the count of what is missing. It is never read
 * as 0. With no delivered orders there is no per-order figure (`value` null), never 0.
 *
 * Delivered is courier-confirmed when a courier is connected and Assumed (Shopify says fulfilled) when none is.
 */
export type CostComponentKey = 'shipping' | 'codFee' | 'packaging' | 'returnLoss';
export const COST_COMPONENT_KEYS: CostComponentKey[] = ['shipping', 'codFee', 'packaging', 'returnLoss'];

export interface CostOrder {
  orderId: string;
  regionKey: string | null;
  regionName: string | null;
  products: Array<{ productId: string; title: string }>;
  delivered: boolean;
  shipping: Measure;
  codFee: Measure;
  /** Custom costs filed under Shipping or Operations. */
  packaging: Measure;
  /** Confirmed return loss of this order; `unknown` when a returned order's loss is not worked out. */
  returnLoss: { amount: number; unknown: boolean };
}

export interface ComponentTotal {
  /** Sum of the known parts. */
  knownAmount: number;
  /** Orders whose part of this component is Unknown. */
  unknownOrders: number;
  /** The component per delivered order; null when there are no delivered orders or any part is Unknown. */
  perDeliveredOrder: number | null;
  state: 'KNOWN' | 'PARTIAL';
}

export interface CostPerDeliveredOrder {
  /** Orders in the window that were counted (not cancelled, store currency). */
  orders: number;
  deliveredOrders: number;
  components: Record<CostComponentKey, ComponentTotal>;
  /** Known parts only, always a number. */
  knownTotal: number;
  /** Whole-window cost per delivered order. Null when nothing was delivered or a component is Unknown. */
  value: number | null;
  /** Value of the known parts per delivered order, so a PARTIAL total still shows what is known. */
  knownValue: number | null;
  state: 'KNOWN' | 'PARTIAL' | 'NO_DELIVERED_ORDERS';
  /** Components that have Unknown parts. */
  missing: CostComponentKey[];
}

export interface CostGroup extends CostPerDeliveredOrder {
  key: string;
  label: string;
  /** Fewer than 5 delivered orders: shown, but not a signal. */
  lowSample: boolean;
}

const round = (value: number) => Math.round(value * 100) / 100;
export const COST_MIN_GROUP_DELIVERED = 5;
const MAX_GROUPS = 25;

class Totals {
  orders = 0;
  delivered = 0;
  private readonly known: Record<CostComponentKey, number> = { shipping: 0, codFee: 0, packaging: 0, returnLoss: 0 };
  private readonly unknown: Record<CostComponentKey, number> = { shipping: 0, codFee: 0, packaging: 0, returnLoss: 0 };

  /** `share` splits an order between the products on it, so a product is not charged for the others' parcels. */
  add(order: CostOrder, share = 1) {
    this.orders += share;
    if (order.delivered) this.delivered += share;
    const parts: Array<[CostComponentKey, Measure]> = [
      ['shipping', order.shipping],
      ['codFee', order.codFee],
      ['packaging', order.packaging],
    ];
    for (const [key, m] of parts) {
      this.known[key] += m.amount * share;
      if (m.total > m.known) this.unknown[key] += share;
    }
    this.known.returnLoss += order.returnLoss.amount * share;
    if (order.returnLoss.unknown) this.unknown.returnLoss += share;
  }

  result(): CostPerDeliveredOrder {
    const delivered = this.delivered;
    const components = Object.fromEntries(
      COST_COMPONENT_KEYS.map((key) => {
        const knownAmount = round(this.known[key]);
        const unknownOrders = Math.round(this.unknown[key]);
        const state: 'KNOWN' | 'PARTIAL' = unknownOrders === 0 ? 'KNOWN' : 'PARTIAL';
        return [key, { knownAmount, unknownOrders, perDeliveredOrder: delivered > 0 && state === 'KNOWN' ? round(knownAmount / delivered) : null, state }];
      }),
    ) as Record<CostComponentKey, ComponentTotal>;
    const missing = COST_COMPONENT_KEYS.filter((k) => components[k].state === 'PARTIAL');
    const knownTotal = round(COST_COMPONENT_KEYS.reduce((sum, k) => sum + this.known[k], 0));
    const state = delivered === 0 ? 'NO_DELIVERED_ORDERS' : missing.length === 0 ? 'KNOWN' : 'PARTIAL';
    return {
      orders: Math.round(this.orders),
      deliveredOrders: Math.round(delivered),
      components,
      knownTotal,
      value: state === 'KNOWN' ? round(knownTotal / delivered) : null,
      knownValue: delivered > 0 ? round(knownTotal / delivered) : null,
      state,
      missing,
    };
  }
}

function groups(map: Map<string, { label: string; totals: Totals }>): CostGroup[] {
  return [...map.entries()]
    .map(([key, { label, totals }]) => {
      const result = totals.result();
      return { key, label, ...result, lowSample: result.deliveredOrders < COST_MIN_GROUP_DELIVERED };
    })
    .sort((a, b) => b.orders - a.orders || a.label.localeCompare(b.label))
    .slice(0, MAX_GROUPS);
}

export function buildCostPerDeliveredOrder(orders: CostOrder[]): { total: CostPerDeliveredOrder; byRegion: CostGroup[]; byProduct: CostGroup[] } {
  const total = new Totals();
  const regions = new Map<string, { label: string; totals: Totals }>();
  const products = new Map<string, { label: string; totals: Totals }>();
  for (const order of orders) {
    total.add(order);
    const regionKey = order.regionKey ?? 'UNKNOWN';
    const region = regions.get(regionKey) ?? { label: order.regionName ?? 'Unknown region', totals: new Totals() };
    region.totals.add(order);
    regions.set(regionKey, region);
    for (const product of order.products) {
      const entry = products.get(product.productId) ?? { label: product.title, totals: new Totals() };
      entry.totals.add(order, 1 / order.products.length);
      products.set(product.productId, entry);
    }
  }
  return { total: total.result(), byRegion: groups(regions), byProduct: groups(products) };
}

/** Relative change of the per-order value against the previous period; null when either side has no known value. */
export function costChange(current: CostPerDeliveredOrder, previous: CostPerDeliveredOrder) {
  if (current.value === null || previous.value === null) return null;
  return { absolute: round(current.value - previous.value), percent: previous.value === 0 ? null : Math.round(((current.value - previous.value) / previous.value) * 1000) / 10 };
}
