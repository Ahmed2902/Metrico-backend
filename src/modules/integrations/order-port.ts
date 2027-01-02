/**
 * Shopify reports "this order was saved" without importing the shipments domain, which sits above providers. The other direction of
 * `shipment-port`: a parcel can arrive before its order, or before the order has its tracking number.
 */
export type SavedOrder = { name: string; shopifyOrderId: string; trackingNumbers: string[] };
export type OrderObserver = (storeId: string, order: SavedOrder) => Promise<void>;

const observers: OrderObserver[] = [];

export function registerOrderObserver(observer: OrderObserver): void {
  observers.push(observer);
}

/** Never throws: a failing observer must not make an order import fail. */
export async function notifyOrderSaved(storeId: string, order: SavedOrder, onError: (error: unknown) => void = () => undefined): Promise<void> {
  for (const observer of observers) {
    try {
      await observer(storeId, order);
    } catch (error) {
      onError(error);
    }
  }
}
