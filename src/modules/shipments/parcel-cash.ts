import { isCodGateway } from '../costs/index.js';

/**
 * The cash on delivery a parcel stands for. Pure.
 *
 * The courier sends an amount only for a parcel that carries cash, and Bosta's documented webhook only once it is delivered. So no
 * amount has two meanings, and the order tells them apart:
 *  - paid by bank transfer or deposit, paid or not yet: the courier collects nothing, a known 0.
 *  - paid already (Shopify says so, its payment methods are known and none is cash on delivery): nothing to collect, a known 0. Without
 *    "paid", a store with its own name for cash ("Pay at the door") would read as 0.
 *  - anything else: not known, null. Never 0.
 * A return the customer asked for brings goods back after the cash was collected, so it carries none.
 */
export interface CashParcel {
  kind: string;
  codAmount: number | null;
  /** What Shopify says of the linked order's payment. Null without a linked order. */
  payment: { status: string | null; gatewayKeys: readonly string[] } | null;
  /** Cash on the other parcels of the order. Only read for the parcel on its way back to the shop (Bosta makes a second one). */
  outboundCod?: readonly (number | null)[];
}

/** A refund comes after a payment. */
const PAID = new Set(['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED']);
const TO_THE_BANK = /(^|_)(bank|instapay)(_|$)/;

export function parcelCash(parcel: CashParcel): number | null {
  if (parcel.kind === 'CUSTOMER_RETURN') return 0;
  if (parcel.kind === 'RETURN_TO_SENDER') {
    const known = (parcel.outboundCod ?? []).filter((amount): amount is number => amount !== null);
    if (known.length > 0) return known.reduce((sum, amount) => sum + amount, 0);
  }
  if (parcel.codAmount !== null) return parcel.codAmount;
  const keys = parcel.payment?.gatewayKeys ?? [];
  if (keys.length === 0 || keys.some(isCodGateway)) return null;
  return PAID.has(parcel.payment?.status ?? '') || keys.every((key) => TO_THE_BANK.test(key)) ? 0 : null;
}

/** What a read of parcels selects of the linked order for `parcelCash`. */
export const parcelOrderSelect = { displayFinancialStatus: true, paymentGateways: { select: { gatewayKey: true } } } as const;
export const parcelPayment = (order: { displayFinancialStatus: string | null; paymentGateways: Array<{ gatewayKey: string }> } | null): CashParcel['payment'] =>
  order && { status: order.displayFinancialStatus, gatewayKeys: order.paymentGateways.map((g) => g.gatewayKey) };
