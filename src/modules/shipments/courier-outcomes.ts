import { deriveCourierRevenueEvidence, type RevenueShipment } from './courier-revenue.js';
import { deriveOrderOutcome, type OrderOutcome } from './order-outcome.js';

/**
 * The Bosta view of delivery: what happened to the orders the courier carried. Pure.
 *
 * The order is the unit, and the numbers come from the same functions the revenue and Money views use
 * (`deriveOrderOutcome`, `deriveCourierRevenueEvidence`), so Delivery, Money, Customers and Ads regions agree
 * for the same store. Rates are fractions (0 to 1) of orders whose outcome is final.
 *
 *  - final = delivered, came back after delivery, or came back without being delivered.
 *  - deliveryRate        = delivered / final
 *  - returnToOriginRate  = came back never delivered / final
 *  - postDeliveryReturnRate = delivered then returned by the customer / final
 *  - averageDeliveryDays = mean days from the Shopify order to the courier's delivery, delivered orders with both dates
 * Refusals are not told apart from other failed deliveries by the courier, so no refusal rate is made up.
 */
export interface OutcomeOrder {
  orderId: string;
  orderCreatedAt: Date;
  regionKey: string | null;
  regionName: string | null;
  products: Array<{ productId: string; title: string }>;
  shipments: OutcomeShipment[];
}

export interface OutcomeShipment extends RevenueShipment {
  /** Cash on delivery the courier collects; null when it gave no amount (never read as 0). */
  codAmount: number | null;
  currencyCode: string | null;
  /** The courier's fee for this parcel's leg; null when it gave none. Optional: only the refusal cost reads it. */
  shippingFee?: number | null;
}

export interface RateValue {
  state: 'AVAILABLE' | 'NO_FINAL_ORDERS';
  value: number | null;
  /** The orders it is a rate of. */
  of: number;
}

/** What the courier charged for parcels that were refused and sent back (never delivered). Fees only; nothing is guessed. */
export interface RefusalFees {
  byCurrency: Array<{ currencyCode: string; amount: number }>;
  /** Refused-order parcels that gave no fee or no currency, so the amount above is only part of the cost. */
  parcelsWithoutFee: number;
}

export interface GroupOutcome {
  key: string;
  label: string;
  orders: number;
  final: number;
  delivered: number;
  returnedToOrigin: number;
  returnedAfterDelivery: number;
  deliveryRate: RateValue;
  returnToOriginRate: RateValue;
  /** Courier fees paid on the parcels of orders that came back without being delivered (AHM-266). */
  refusalFees: RefusalFees;
  /** Fewer than 5 final orders: shown, but a rate from so few is not a signal. */
  lowSample: boolean;
}

export interface CourierOutcomeSummary {
  orders: number;
  funnel: Record<OrderOutcome, number>;
  final: number;
  delivered: number;
  returnedToOrigin: number;
  returnedAfterDelivery: number;
  deliveryRate: RateValue;
  returnToOriginRate: RateValue;
  postDeliveryReturnRate: RateValue;
  averageDeliveryDays: { state: 'AVAILABLE' | 'NO_DELIVERED_ORDERS'; value: number | null; sample: number; withoutDates: number };
  cashAtRisk: { byCurrency: Array<{ currencyCode: string; amount: number }>; shipmentsWithoutAmount: number; shipmentsWithoutCurrency: number };
  byRegion: GroupOutcome[];
  byProduct: GroupOutcome[];
}

const OUTCOMES: OrderOutcome[] = ['NO_SHIPMENT', 'IN_PROGRESS', 'DELIVERED', 'PARTIALLY_DELIVERED', 'RETURNED', 'FAILED', 'CANCELLED', 'UNKNOWN'];
const MIN_GROUP_FINAL = 5;
const MAX_GROUPS = 25;
const DAY = 86_400_000;
/** The goods are on their way back to the shop without a delivery, so no cash comes from this order. With Bosta the way back can be a parcel of its own. */
export function comingBack(shipments: ReadonlyArray<{ kind: string; status: string; successorShipmentId?: string | null | undefined }>): boolean {
  const live = shipments.filter((s) => !s.successorShipmentId && s.kind !== 'CUSTOMER_RETURN');
  return !live.some((s) => s.kind !== 'RETURN_TO_SENDER' && s.status === 'DELIVERED') && live.some((s) => (s.kind === 'RETURN_TO_SENDER' && s.status !== 'CANCELLED') || s.status === 'RETURN_IN_PROGRESS');
}

const AT_RISK_STATUSES = ['CREATED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'EXCEPTION', 'DELIVERY_FAILED'];

function rate(part: number, final: number): RateValue {
  return final === 0 ? { state: 'NO_FINAL_ORDERS', value: null, of: 0 } : { state: 'AVAILABLE', value: part / final, of: final };
}

/** The fees on the live parcels of one refused order, shared by the products on it. */
interface OrderFees {
  byCurrency: Map<string, number>;
  withoutFee: number;
  /** The share of this order that belongs to the group being tallied (1 / distinct products). */
  share: number;
}

function refusedOrderFees(shipments: OutcomeShipment[]): Omit<OrderFees, 'share'> {
  const byCurrency = new Map<string, number>();
  let withoutFee = 0;
  for (const shipment of shipments) {
    if (shipment.successorShipmentId || shipment.status === 'CANCELLED') continue;
    if (shipment.shippingFee === null || shipment.shippingFee === undefined || shipment.currencyCode === null) withoutFee += 1;
    else byCurrency.set(shipment.currencyCode, (byCurrency.get(shipment.currencyCode) ?? 0) + shipment.shippingFee);
  }
  return { byCurrency, withoutFee };
}

class Tally {
  orders = 0;
  final = 0;
  delivered = 0;
  returnedToOrigin = 0;
  returnedAfterDelivery = 0;
  private readonly fees = new Map<string, number>();
  private feesMissing = 0;
  add(verified: 'DELIVERED' | 'RETURNED' | 'CANCELLED' | 'FAILED' | null, reason: string, fees?: OrderFees) {
    this.orders += 1;
    if (verified === 'DELIVERED') {
      this.final += 1;
      this.delivered += 1;
    } else if (verified === 'RETURNED') {
      this.final += 1;
      this.returnedAfterDelivery += 1;
    } else if (verified === 'FAILED' && reason === 'RETURNED_BEFORE_DELIVERY') {
      this.final += 1;
      this.returnedToOrigin += 1;
      if (fees) {
        for (const [currency, amount] of fees.byCurrency) this.fees.set(currency, (this.fees.get(currency) ?? 0) + amount * fees.share);
        this.feesMissing += fees.withoutFee * fees.share;
      }
    }
  }
  group(key: string, label: string): GroupOutcome {
    return {
      key,
      label,
      orders: this.orders,
      final: this.final,
      delivered: this.delivered,
      returnedToOrigin: this.returnedToOrigin,
      returnedAfterDelivery: this.returnedAfterDelivery,
      deliveryRate: rate(this.delivered, this.final),
      returnToOriginRate: rate(this.returnedToOrigin, this.final),
      refusalFees: {
        byCurrency: [...this.fees.entries()].map(([currencyCode, amount]) => ({ currencyCode, amount: Math.round(amount * 100) / 100 })).sort((a, b) => a.currencyCode.localeCompare(b.currencyCode)),
        parcelsWithoutFee: Math.round(this.feesMissing),
      },
      lowSample: this.final < MIN_GROUP_FINAL,
    };
  }
}

function groups(tallies: Map<string, { label: string; tally: Tally }>): GroupOutcome[] {
  return [...tallies.entries()]
    .map(([key, v]) => v.tally.group(key, v.label))
    .sort((a, b) => b.orders - a.orders || a.label.localeCompare(b.label))
    .slice(0, MAX_GROUPS);
}

export const COURIER_OUTCOME_MIN_GROUP = MIN_GROUP_FINAL;

export function summariseCourierOutcomes(orders: OutcomeOrder[]): CourierOutcomeSummary {
  const funnel = Object.fromEntries(OUTCOMES.map((o) => [o, 0])) as Record<OrderOutcome, number>;
  const total = new Tally();
  const regions = new Map<string, { label: string; tally: Tally }>();
  const products = new Map<string, { label: string; tally: Tally }>();
  let days = 0;
  let daySample = 0;
  let withoutDates = 0;
  const cash = new Map<string, number>();
  let noAmount = 0;
  let noCurrency = 0;

  for (const order of orders) {
    const { outcome } = deriveOrderOutcome(order.shipments);
    funnel[outcome] += 1;
    // Orders with no shipment are not courier orders; they are in the funnel but not in any rate.
    if (outcome === 'NO_SHIPMENT') continue;

    const evidence = deriveCourierRevenueEvidence(order.shipments);
    const orderFees = evidence.reason === 'RETURNED_BEFORE_DELIVERY' ? refusedOrderFees(order.shipments) : null;
    total.add(evidence.verifiedOutcome, evidence.reason, orderFees ? { ...orderFees, share: 1 } : undefined);
    const regionKey = order.regionKey ?? 'UNKNOWN';
    const regionEntry = regions.get(regionKey) ?? { label: order.regionName ?? 'Unknown region', tally: new Tally() };
    regionEntry.tally.add(evidence.verifiedOutcome, evidence.reason, orderFees ? { ...orderFees, share: 1 } : undefined);
    regions.set(regionKey, regionEntry);
    for (const product of order.products) {
      const entry = products.get(product.productId) ?? { label: product.title, tally: new Tally() };
      // An order of several products shares its fees between them, so a product is not charged for the others' parcels.
      entry.tally.add(evidence.verifiedOutcome, evidence.reason, orderFees ? { ...orderFees, share: 1 / order.products.length } : undefined);
      products.set(product.productId, entry);
    }

    if (evidence.verifiedOutcome === 'DELIVERED') {
      if (evidence.eventAt) {
        days += Math.max(0, (evidence.eventAt.getTime() - order.orderCreatedAt.getTime()) / DAY);
        daySample += 1;
      } else withoutDates += 1;
    }

    // Cash still out with the courier: a live outbound shipment that has not been delivered or returned. A parcel on its way back brings no cash,
    // also when the way back is a parcel of its own and the first one stays "failed".
    if (evidence.verifiedOutcome !== null || comingBack(order.shipments)) continue;
    const live = order.shipments.filter((s) => !s.successorShipmentId && (s.kind === 'FORWARD' || s.kind === 'EXCHANGE' || s.kind === 'UNKNOWN'));
    for (const shipment of live) {
      if (!AT_RISK_STATUSES.includes(shipment.status)) continue;
      if (shipment.codAmount === null) noAmount += 1;
      else if (shipment.codAmount > 0) {
        if (shipment.currencyCode === null) noCurrency += 1;
        else cash.set(shipment.currencyCode, (cash.get(shipment.currencyCode) ?? 0) + shipment.codAmount);
      }
    }
  }

  return {
    orders: orders.length,
    funnel,
    final: total.final,
    delivered: total.delivered,
    returnedToOrigin: total.returnedToOrigin,
    returnedAfterDelivery: total.returnedAfterDelivery,
    deliveryRate: rate(total.delivered, total.final),
    returnToOriginRate: rate(total.returnedToOrigin, total.final),
    postDeliveryReturnRate: rate(total.returnedAfterDelivery, total.final),
    averageDeliveryDays:
      daySample === 0
        ? { state: 'NO_DELIVERED_ORDERS', value: null, sample: 0, withoutDates }
        : { state: 'AVAILABLE', value: Math.round((days / daySample) * 10) / 10, sample: daySample, withoutDates },
    cashAtRisk: {
      byCurrency: [...cash.entries()].map(([currencyCode, amount]) => ({ currencyCode, amount: Math.round(amount * 100) / 100 })).sort((a, b) => a.currencyCode.localeCompare(b.currencyCode)),
      shipmentsWithoutAmount: noAmount,
      shipmentsWithoutCurrency: noCurrency,
    },
    byRegion: groups(regions),
    byProduct: groups(products),
  };
}
