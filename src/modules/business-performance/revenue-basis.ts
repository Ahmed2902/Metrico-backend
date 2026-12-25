import { measure, type Measure, type OrderMoney } from './money-statement.js';
import { orderValues } from './money-inputs.js';

/**
 * When revenue counts on the Money statement (AHM-273, 13.5). Pure.
 *
 *  - ORDER_PLACED (default): the day the order was created. What the statement has always done.
 *  - DELIVERED: the day the parcel was delivered. With a courier it is courier-confirmed (the courier's delivery date);
 *    without one, Shopify "fulfilled" stands in as Assumed delivery and the order keeps its creation day, because Shopify
 *    fulfilment dates are not stored. An order not delivered yet is not revenue: it sits in "Pending delivery".
 *
 * There is no "paid out" basis with an assumed delay any more (Ahmed, 2026-12-12): the cash the courier and the payment
 * gateways really report is shown as its own stages in `money-flow.ts`, on the day they report it.
 *
 * Under DELIVERED every money line of an order follows the delivery day (cost of goods, shipping, payment fees, other
 * costs), so contribution stays consistent. An order whose parcel never reached the customer (came back, failed or was
 * cancelled) earns no revenue and carries no product cost (the goods came back; damage is the return loss), but the
 * shipping, fees and other costs of the trip are real and stay, dated with the day the courier closed it.
 * Ad spend stays on the day it was spent; return loss stays on the day it was confirmed.
 */
export const REVENUE_BASES = ['ORDER_PLACED', 'DELIVERED'] as const;
export type RevenueBasis = (typeof REVENUE_BASES)[number];

/** How many days before the range an order may have been placed and still be counted when it is delivered in the range. */
export const DELIVERED_LOOKBACK_DAYS = 60;

/** No basis is unavailable. */
export const BASIS_UNAVAILABLE: Partial<Record<RevenueBasis, string>> = {};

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
  return { ...money, date, grossSales: ZERO, discounts: ZERO, refunds: ZERO, ...(money.taxInPrices ? { taxInPrices: ZERO, taxCollected: ZERO } : {}), shippingCharged: ZERO, cogsUnit: ZERO, cogsCustom: ZERO };
}

export function applyDeliveredBasis(orders: BasisOrder[], range: { from: string; to: string }): BasisResult {
  const out: Array<{ orderId: string; money: OrderMoney }> = [];
  const pending = { orders: 0, netRevenue: 0, unknownOrders: 0 };
  const counted = { courierConfirmed: 0, assumed: 0, notDelivered: 0, withoutDeliveryDate: 0 };
  const inRange = (date: string) => date >= range.from && date <= range.to;

  for (const order of orders) {
    const { shipment } = order;
    if (shipment && shipment.verified === 'DELIVERED') {
      const date = shipment.eventDate ?? order.orderDate;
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
      if (inRange(order.orderDate)) counted.assumed += 1;
      out.push({ orderId: order.orderId, money: order.money });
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

