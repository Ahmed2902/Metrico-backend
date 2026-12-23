import { deriveCourierRevenueEvidence, returnReasonSide, type RevenueShipment } from '../shipments/index.js';

/**
 * Open cash-on-delivery orders whose buyer refused parcels from this store before (AHM-302, option 2). Pure and advice only.
 *
 * A buyer is only the store-scoped hash Metrico already keeps (`customerKey`). It is used to join orders and never leaves this file.
 * No name, phone or address is read. Only this store's own history counts.
 */
export const REFUSAL_RISK_CONFIG = {
  historyDays: 365,
  /** The buyer's newest finished orders that count. Older behaviour says less. */
  maxHistoryOrders: 10,
  /** One refusal among many accepted orders is not a pattern. */
  minRefusedShare: 1 / 3,
} as const;

export interface OpenOrder {
  id: string;
  name: string;
  createdAt: Date;
  /** Null for a guest order, or when customer sync is off. */
  buyer: string | null;
}
export interface PastOrder {
  id: string;
  createdAt: Date;
  buyer: string;
  shipments: RevenueShipment[];
  /** The courier's wording on the last failed attempt. Never returned. */
  reasonText: string | null;
}
export interface RefusalRiskOrder {
  orderId: string;
  name: string;
  createdAt: Date;
  refusedOrders: number;
  finishedOrders: number;
  label: string;
}

/** True when refused, false when accepted, null when it says nothing about the buyer (not finished, cancelled, or the store's or courier's fault). */
function refusedByBuyer(order: PastOrder): boolean | null {
  const { reason } = deriveCourierRevenueEvidence(order.shipments);
  if (reason === 'DELIVERED' || reason === 'CUSTOMER_RETURN_COMPLETED' || reason === 'RETURNED_AFTER_DELIVERY') return false;
  if (reason !== 'RETURNED_BEFORE_DELIVERY') return null;
  const side = returnReasonSide(order.reasonText);
  return side === 'STORE' || side === 'COURIER' ? null : true;
}

export function refusalRisk(open: OpenOrder[], past: PastOrder[], config = REFUSAL_RISK_CONFIG): RefusalRiskOrder[] {
  const byBuyer = new Map<string, Array<{ id: string; createdAt: Date; refused: boolean }>>();
  for (const order of past) {
    const refused = refusedByBuyer(order);
    if (refused !== null) byBuyer.set(order.buyer, [...(byBuyer.get(order.buyer) ?? []), { id: order.id, createdAt: order.createdAt, refused }]);
  }
  return open
    .flatMap((order): RefusalRiskOrder[] => {
      if (!order.buyer) return [];
      const history = (byBuyer.get(order.buyer) ?? [])
        .filter((h) => h.id !== order.id)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, config.maxHistoryOrders);
      const refusedOrders = history.filter((h) => h.refused).length;
      if (refusedOrders === 0 || refusedOrders / history.length < config.minRefusedShare) return [];
      return [{ orderId: order.id, name: order.name, createdAt: order.createdAt, refusedOrders, finishedOrders: history.length, label: history.length === 1 ? 'Refused the last order' : `Refused before: ${refusedOrders} of last ${history.length}` }];
    })
    .sort((a, b) => b.refusedOrders - a.refusedOrders || b.createdAt.getTime() - a.createdAt.getTime());
}
