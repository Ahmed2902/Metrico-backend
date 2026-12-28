import { dateWindow } from './store-dates.js';

/** Store-local days in which a courier closed a parcel. */
export interface ClosedIn {
  from: string;
  to: string;
}

/** Which orders a read takes besides the usual ones. `closedIn` keeps only orders with a parcel closed in those days, `orderId` only that one. */
export interface OrderTrips {
  closedIn?: ClosedIn;
  orderId?: string;
}

/** `where` for the one order of a read about one order. */
export const oneOrderWhere = (trips: OrderTrips | undefined) => (trips?.orderId ? { id: trips.orderId } : {});

/** `where` for orders with a parcel the courier delivered, brought back or cancelled in those days. Its last status decides, so an order with several parcels can match and still not be closed. */
export function closedParcelWhere(storeId: string, closedIn: ClosedIn | undefined, timeZone: string) {
  if (!closedIn) return {};
  const { instantFrom, instantTo } = dateWindow(closedIn.from, closedIn.to, timeZone);
  return { courierShipments: { some: { storeId, status: { in: ['DELIVERED' as const, 'RETURNED' as const, 'CANCELLED' as const] }, statusOccurredAt: { gte: instantFrom, lte: instantTo } } } };
}

/**
 * `where` for the orders whose sale is dated in those days: by the day the courier closed the parcel, and by the day the order was
 * placed when no parcel of it was closed on another day. A store without parcels gets its orders by the day they were placed.
 */
export function datedInWhere(storeId: string, window: { from: Date; to: Date }) {
  const { from, to } = window;
  const closed = { storeId, status: { in: ['DELIVERED' as const, 'RETURNED' as const, 'CANCELLED' as const] } };
  return {
    OR: [
      { courierShipments: { some: { ...closed, statusOccurredAt: { gte: from, lte: to } } } },
      { shopifyCreatedAt: { gte: from, lte: to }, courierShipments: { none: { ...closed, OR: [{ statusOccurredAt: { lt: from } }, { statusOccurredAt: { gt: to } }] } } },
    ],
  };
}

/**
 * `where` for the orders a statement reads. Without `trips`: the ones not cancelled in Shopify. With it also a cancelled one whose parcel
 * came back: a refused order is often cancelled afterwards, and the courier still charged for the trip (REV-16).
 */
export function countedOrderWhere(storeId: string, trips: OrderTrips | undefined, timeZone: string) {
  if (!trips) return { cancelledAt: null };
  return { AND: [oneOrderWhere(trips), closedParcelWhere(storeId, trips.closedIn, timeZone), { OR: [{ cancelledAt: null }, { courierShipments: { some: { storeId, status: 'RETURNED' as const } } }] }] };
}
export type CountedOrderWhere = ReturnType<typeof countedOrderWhere>;
export type ClosedParcelWhere = ReturnType<typeof closedParcelWhere>;

/**
 * The orders behind the money of a range of days, for a store whose sales count on delivery (docs/COURIER_PROFIT.md). For a reader that
 * sums order lines itself, so it counts exactly the orders Money counts.
 */
export interface CourierSales {
  /** The sales of the range, by the day they count. */
  counted: string[];
  /** The parcels that closed in the range without a delivery. */
  notDelivered: string[];
  /** Orders placed in the range with no final word from the courier: on their way, or without a parcel yet. */
  waiting: string[];
  /** When the oldest of the counted orders was placed: it can be long before the range. Null when there is none. */
  oldest: Date | null;
}

/** Reads them for a range of store days. Null for a store that counts a sale on the day it is placed. */
export type ReadCourierSales = (storeId: string, from: string, to: string) => Promise<CourierSales | null>;

/** Both windows of a comparison. Null for a store that counts a sale on the day it is placed. */
export async function courierSalesOf(read: ReadCourierSales | null | undefined, storeId: string, windows: { current: { fromDate: string; toDate: string }; comparison: { fromDate: string; toDate: string } }) {
  if (!read) return null;
  const [current, comparison] = await Promise.all([read(storeId, windows.current.fromDate, windows.current.toDate), read(storeId, windows.comparison.fromDate, windows.comparison.toDate)]);
  return current && comparison ? { current, comparison } : null;
}
