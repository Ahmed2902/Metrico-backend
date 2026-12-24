/**
 * Courier fees per order (AHM-211, 08.9). Pure: no database, no clock.
 *
 * The fees are the ones the courier reports on the shipments linked to the order (`shippingFeeAmount`, `codFeeAmount`).
 * A shipment replaced by a successor is left out (the successor carries the live fee), and so is a cancelled one.
 *
 *  - Shipping cost: the delivery legs (FORWARD, EXCHANGE). No linked delivery shipment, or any leg without a fee, or a fee
 *    with no currency, makes the cost Unknown with the reason: a partial sum would understate and is never shown as the cost.
 *  - COD fee: the courier's cash-on-delivery collection fee on those same legs, same rules.
 *  - Return shipping fee: the return legs (CUSTOMER_RETURN, RETURN_TO_SENDER). No return shipment at all is "none", not
 *    Unknown. It feeds the return-loss costs (AHM-183) as RETURN_SHIPPING.
 *
 * No currency conversion: a fee in another currency than the order is Unknown. Bosta does not say the currency in its
 * webhook, so a fee whose currency was never recorded is Unknown rather than assumed (docs/BOSTA_CONNECTION.md).
 */
export type CourierFeeKind = 'FORWARD' | 'EXCHANGE' | 'CUSTOMER_RETURN' | 'RETURN_TO_SENDER' | 'CASH_COLLECTION' | 'UNKNOWN';

export interface CourierFeeShipment {
  shipmentId: string;
  provider: string;
  kind: CourierFeeKind;
  status: string;
  shippingFee: number | null;
  codFee: number | null;
  currencyCode: string | null;
  /** True when a recreated shipment replaced this one. */
  superseded: boolean;
}

export type CourierFeeUnknownReason = 'NO_LINKED_SHIPMENT' | 'COURIER_FEE_MISSING' | 'CURRENCY_UNKNOWN' | 'CURRENCY_MISMATCH';

export interface CourierFeeResult {
  status: 'KNOWN' | 'UNKNOWN' | 'NONE';
  amount: number | null;
  reason: CourierFeeUnknownReason | null;
  provider: string | null;
  /** Shipments the amount sums, and how many of the legs lacked a fee. */
  shipments: number;
  missing: number;
}

const DELIVERY: ReadonlySet<CourierFeeKind> = new Set(['FORWARD', 'EXCHANGE']);
const RETURN: ReadonlySet<CourierFeeKind> = new Set(['CUSTOMER_RETURN', 'RETURN_TO_SENDER']);
const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

const live = (s: CourierFeeShipment) => !s.superseded && s.status !== 'CANCELLED';

function sum(
  legs: CourierFeeShipment[],
  orderCurrency: string,
  pick: (s: CourierFeeShipment) => number | null,
  whenEmpty: CourierFeeResult,
): CourierFeeResult {
  if (legs.length === 0) return whenEmpty;
  const provider = legs[0]!.provider;
  const missing = legs.filter((s) => pick(s) === null).length;
  const unknown = (reason: CourierFeeUnknownReason): CourierFeeResult => ({ status: 'UNKNOWN', amount: null, reason, provider, shipments: legs.length, missing });
  if (missing > 0) return unknown('COURIER_FEE_MISSING');
  if (legs.some((s) => s.currencyCode === null)) return unknown('CURRENCY_UNKNOWN');
  if (legs.some((s) => s.currencyCode !== orderCurrency)) return unknown('CURRENCY_MISMATCH');
  return { status: 'KNOWN', amount: round(legs.reduce((total, s) => total + pick(s)!, 0)), reason: null, provider, shipments: legs.length, missing: 0 };
}

const none: CourierFeeResult = { status: 'NONE', amount: null, reason: null, provider: null, shipments: 0, missing: 0 };
const noShipment: CourierFeeResult = { status: 'UNKNOWN', amount: null, reason: 'NO_LINKED_SHIPMENT', provider: null, shipments: 0, missing: 0 };

/** The courier's delivery fee for the order, summed over its delivery shipments. */
export function resolveCourierShippingFee(orderCurrency: string, shipments: CourierFeeShipment[]): CourierFeeResult {
  return sum(shipments.filter((s) => live(s) && DELIVERY.has(s.kind)), orderCurrency, (s) => s.shippingFee, noShipment);
}

/** The courier's cash-on-delivery collection fee for the order. */
export function resolveCourierCodFee(orderCurrency: string, shipments: CourierFeeShipment[]): CourierFeeResult {
  return sum(shipments.filter((s) => live(s) && DELIVERY.has(s.kind)), orderCurrency, (s) => s.codFee, noShipment);
}

/** The courier's fee for returning the order's goods. `NONE` when no return shipment exists. */
export function resolveCourierReturnFee(orderCurrency: string, shipments: CourierFeeShipment[]): CourierFeeResult {
  return sum(shipments.filter((s) => live(s) && RETURN.has(s.kind)), orderCurrency, (s) => s.shippingFee, none);
}

/** A gateway name that means cash on delivery (`Cash on Delivery (COD)` becomes `cash_on_delivery_cod`), in English or Arabic. */
export const isCodGateway = (gatewayKey: string): boolean => /(^|_)(cod|cash_on_delivery|عند_(ال)?[اإ]ستلام|عند_(ال)?توصيل)(_|$)/.test(gatewayKey);

export const COURIER_LABELS: Record<string, string> = { BOSTA: 'Bosta' };
export const courierLabel = (provider: string | null): string => (provider ? (COURIER_LABELS[provider] ?? provider) : 'Courier');
