import { addDateDays } from '../../lib/store-dates.js';
import { measure, type Measure, type OrderMoney } from './money-statement.js';
import { orderValues } from './money-inputs.js';

/**
 * When revenue counts on the Money statement (AHM-273, 13.5). Pure.
 *
 *  - ORDER_PLACED (default): the day the order was created. What the statement has always done.
 *  - DELIVERED: the day the parcel was delivered. With a courier it is courier-confirmed (the courier's delivery date);
 *    without one, Shopify "fulfilled" stands in as Assumed delivery and the order keeps its creation day, because Shopify
 *    fulfilment dates are not stored. An order not delivered yet is not revenue: it sits in "Pending delivery".
 *  - CASH_PAID_OUT: when the cash reaches the merchant. Metrico cannot read courier payouts yet (AHM-272), so it ASSUMES every
 *    delivered order's cash is transferred PAYOUT_LAG_DAYS after delivery. It is always labelled Assumed.
 *
 * Under DELIVERED every money line of an order follows the delivery day (cost of goods, shipping, payment fees, other
 * costs), so contribution stays consistent. An order whose parcel never reached the customer (came back, failed or was
 * cancelled) earns no revenue and carries no product cost (the goods came back; damage is the return loss), but the
 * shipping, fees and other costs of the trip are real and stay, dated with the day the courier closed it.
 * Ad spend stays on the day it was spent; return loss stays on the day it was confirmed.
 */
export const REVENUE_BASES = ['ORDER_PLACED', 'DELIVERED', 'CASH_PAID_OUT'] as const;
export type RevenueBasis = (typeof REVENUE_BASES)[number];

/** How many days before the range an order may have been placed and still be counted when it is delivered in the range. */
export const DELIVERED_LOOKBACK_DAYS = 60;

/** No basis is unavailable any more: Paid out works on an assumption, stated in `revenueBasis.assumption`. */
export const BASIS_UNAVAILABLE: Partial<Record<RevenueBasis, string>> = {};

/** The assumed days between a delivery and its cash being transferred to the merchant. Bosta credits collected cash daily and pays out two or three times a week. */
export const PAYOUT_LAG_DAYS = 3;
export const PAYOUT_ASSUMPTION = `Assumed: every delivered order's collected cash is counted as transferred ${PAYOUT_LAG_DAYS} days after delivery. Metrico does not read the courier's payouts yet, so this is not a confirmed transfer.`;

export type VerifiedCourierOutcome = 'DELIVERED' | 'RETURNED' | 'CANCELLED' | 'FAILED';

export interface BasisOrder {
  orderId: string;
  /** Creation day in the store timezone. */
  orderDate: string;
  money: OrderMoney;
  /** Shopify says the order is fulfilled. */
  fulfilled: boolean;
  /** The courier's verdict and its day, when the order has a shipment. `verified` null means not final yet. */
  shipment: { verified: VerifiedCourierOutcome | null; eventDate: string | null } | null;
  /** No courier is connected, or the order was created before it was: there is no shipment to wait for. */
  noShipmentExpected: boolean;
}

export interface BasisResult {
  /** Orders to put on the statement, each dated with the day its money counts. */
  orders: Array<{ orderId: string; money: OrderMoney }>;
  pending: { orders: number; netRevenue: number; unknownOrders: number };
  counted: { courierConfirmed: number; assumed: number; notDelivered: number; withoutDeliveryDate: number };
}

const ZERO: Measure = measure(0, 1, 1);

/** The order with no revenue and no product cost: it never reached the customer. */
function notDelivered(money: OrderMoney, date: string): OrderMoney {
  return { ...money, date, grossSales: ZERO, discounts: ZERO, refunds: ZERO, shippingCharged: ZERO, cogsUnit: ZERO, cogsCustom: ZERO };
}

export function applyDeliveredBasis(orders: BasisOrder[], range: { from: string; to: string }, options: { payoutLagDays?: number } = {}): BasisResult {
  const lag = options.payoutLagDays ?? 0;
  /** A delivered order's money counts on its delivery day, or `lag` days later when the cash is assumed transferred. */
  const countedOn = (date: string) => (lag > 0 ? addDateDays(date, lag) : date);
  const out: Array<{ orderId: string; money: OrderMoney }> = [];
  const pending = { orders: 0, netRevenue: 0, unknownOrders: 0 };
  const counted = { courierConfirmed: 0, assumed: 0, notDelivered: 0, withoutDeliveryDate: 0 };
  const inRange = (date: string) => date >= range.from && date <= range.to;

  for (const order of orders) {
    const { shipment } = order;
    if (shipment && shipment.verified === 'DELIVERED') {
      const date = countedOn(shipment.eventDate ?? order.orderDate);
      if (shipment.eventDate === null && inRange(date)) counted.withoutDeliveryDate += 1;
      if (inRange(date)) counted.courierConfirmed += 1;
      out.push({ orderId: order.orderId, money: { ...order.money, date } });
      continue;
    }
    if (shipment && shipment.verified !== null) {
      // Came back, failed or was cancelled: closed without a delivery.
      const date = shipment.eventDate ?? order.orderDate;
      if (inRange(date)) counted.notDelivered += 1;
      out.push({ orderId: order.orderId, money: notDelivered(order.money, date) });
      continue;
    }
    if (shipment === null && order.noShipmentExpected && order.fulfilled) {
      // Never had a shipment to wait for: Shopify fulfilment stands in, on the day it was placed.
      const date = countedOn(order.orderDate);
      if (inRange(date)) counted.assumed += 1;
      out.push({ orderId: order.orderId, money: lag > 0 ? { ...order.money, date } : order.money });
      continue;
    }
    // Not delivered yet, or no courier shipment yet: pending. Only orders placed in the range are listed.
    if (!inRange(order.orderDate)) continue;
    pending.orders += 1;
    const { netRevenue } = orderValues(order.money);
    if (netRevenue === null) pending.unknownOrders += 1;
    else pending.netRevenue = Math.round((pending.netRevenue + netRevenue) * 100) / 100;
  }
  return { orders: out, pending, counted };
}

