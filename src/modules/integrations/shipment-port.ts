/**
 * A courier provider (such as Bosta) reports "this shipment changed" without importing the shipments
 * domain, which sits above providers and imports orders. The domain registers an observer when its module loads,
 * the same way provider-sync-port works for advertising.
 */
export type ShipmentObserver = (storeId: string, shipmentId: string) => Promise<void>;

const observers: ShipmentObserver[] = [];

export function registerShipmentObserver(observer: ShipmentObserver): void {
  observers.push(observer);
}

/** Never throws: a failing observer must not make a webhook or sync fail. */
export async function notifyShipmentChanged(
  storeId: string,
  shipmentId: string,
  onError: (error: unknown) => void = () => undefined,
): Promise<void> {
  for (const observer of observers) {
    try {
      await observer(storeId, shipmentId);
    } catch (error) {
      onError(error);
    }
  }
}
