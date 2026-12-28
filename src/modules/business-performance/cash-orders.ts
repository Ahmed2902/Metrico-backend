/**
 * Turns stored orders into the cash the forecast counts: how each was paid, what the customer pays, what it costs and what the
 * courier says. Pure. How an order was paid comes from its gateway, its cash on delivery parcel or a matched gateway payment,
 * never from Shopify's payment status.
 */
import { isCodGateway, resolveCourierReturnFee, type CourierFeeShipment } from '../costs/index.js';
import { comingBack, deriveCourierRevenueEvidence, summariseCourierOutcomes, type OutcomeShipment } from '../shipments/index.js';
import { storeDate } from '../../lib/store-dates.js';
import type { CashDelivery, CashOrder, UnknownCost } from './cash-forecast.js';

export type CashShipment = OutcomeShipment & CourierFeeShipment;

export interface CashOrderRow {
  orderId: string;
  createdAt: Date;
  financialStatus: string | null;
  /** Shopify's current total: what is left after refunds. */
  total: number | null;
  /** Refund payments that went through. */
  refunds: Array<{ amount: number | null; currency: string | null }>;
  gatewayKeys: string[];
  shipments: CashShipment[];
}

/** Fewer finished cash on delivery orders than this do not make a rate. */
export const MIN_FINISHED_COD_ORDERS = 30;
/** The rate is read from orders old enough to be finished: created 74 to 15 days ago. */
export const RATE_FROM_DAYS = 74;
export const RATE_TO_DAYS = 15;

const OUTBOUND: ReadonlySet<string> = new Set(['FORWARD', 'EXCHANGE', 'UNKNOWN']);
const outbound = (row: CashOrderRow) => row.shipments.filter((s) => !s.superseded && s.status !== 'CANCELLED' && OUTBOUND.has(s.kind));

export function paymentMethodOf(row: CashOrderRow, paidThroughGateway: ReadonlySet<string>): CashOrder['method'] {
  if (row.gatewayKeys.length > 0) {
    const cod = row.gatewayKeys.filter(isCodGateway).length;
    if (cod === 0) return 'CARD';
    // Cash on delivery next to another gateway: Shopify does not say how much each took.
    return cod === row.gatewayKeys.length ? 'COD' : null;
  }
  const codParcel = outbound(row).some((s) => s.codAmount !== null && s.codAmount > 0);
  const gatewayPaid = paidThroughGateway.has(row.orderId);
  if (codParcel === gatewayPaid) return null;
  return codParcel ? 'COD' : 'CARD';
}

/** Refund payments made so far. Null when one has no amount, or is in another currency. */
export function refundedOf(row: CashOrderRow, currency: string): number | null {
  let sum = 0;
  for (const refund of row.refunds) {
    if (refund.amount === null || (refund.currency !== null && refund.currency !== currency)) return null;
    sum += refund.amount;
  }
  return sum;
}

function deliveryOf(row: CashOrderRow, connectedSince: Date | null, timeZone: string): CashDelivery | 'CANCELLED' {
  const { verifiedOutcome, reason, eventAt, recognisedAt } = deriveCourierRevenueEvidence(row.shipments);
  if (reason === 'NO_SHIPMENT') return connectedSince !== null && row.createdAt >= connectedSince ? { state: 'NO_PARCEL_YET' } : null;
  const day = (at: Date | null) => (at === null ? null : storeDate(at, timeZone));
  if (verifiedOutcome === 'DELIVERED') return { state: 'DELIVERED', date: day(eventAt) };
  // The customer sent it back after it was delivered: the courier did collect the cash. Paying it back is on the refunds line.
  if (verifiedOutcome === 'RETURNED') return { state: 'DELIVERED', date: day(recognisedAt) };
  if (verifiedOutcome === 'FAILED') return { state: 'NOT_COLLECTED', date: day(eventAt) };
  if (verifiedOutcome === 'CANCELLED') return 'CANCELLED';
  // Refused and still on its way back: nothing will be collected.
  return comingBack(row.shipments) ? { state: 'NOT_COLLECTED', date: null } : { state: 'ON_THE_WAY' };
}

const PAID = new Set(['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED']);
const NEVER_PAID = new Set(['VOIDED', 'EXPIRED']);

/** One order as cash, or null when no money moves for it: a card order that was not paid, a voided order, a cancelled delivery. */
export function cashOrderOf(
  row: CashOrderRow,
  costs: { date: string; costs: number | null; unknownCosts?: readonly UnknownCost[]; returnShipping: number | null | undefined },
  context: { currency: string; timeZone: string; connectedSince: Date | null; paidThroughGateway: ReadonlySet<string> },
): CashOrder | null {
  const method = paymentMethodOf(row, context.paidThroughGateway);
  const status = row.financialStatus?.toUpperCase() ?? null;
  const parcels = outbound(row);
  const refunded = refundedOf(row, context.currency);
  let receipt = row.total === null || refunded === null ? null : row.total + refunded;
  let delivery: CashDelivery = null;

  if (method === 'CARD') {
    // Part of the money came in, and Shopify does not say how much. No status at all is not known either.
    if (status === null || status === 'PARTIALLY_PAID') receipt = null;
    else if (!PAID.has(status)) return null;
  } else {
    if (status !== null && NEVER_PAID.has(status) && parcels.length === 0) return null;
    const found = deliveryOf(row, context.connectedSince, context.timeZone);
    if (found === 'CANCELLED') return null;
    delivery = found;
    // What the courier collects, when it says so in the store currency. Otherwise what the order comes to.
    if (method === 'COD' && parcels.length > 0 && parcels.every((s) => s.codAmount !== null && s.currencyCode === context.currency)) receipt = parcels.reduce((sum, s) => sum + s.codAmount!, 0);
  }

  let returnShipping = costs.returnShipping;
  if (returnShipping === undefined) {
    const fee = resolveCourierReturnFee(context.currency, row.shipments);
    returnShipping = fee.status === 'NONE' ? 0 : fee.amount;
  }
  const known = { date: costs.date, method, receipt, refunded: refunded ?? 0, delivery };
  if (costs.costs !== null && returnShipping !== null) return { ...known, costs: costs.costs + returnShipping };
  return { ...known, costs: null, unknownCosts: [...(costs.costs === null ? (costs.unknownCosts ?? (['OTHER'] as const)) : []), ...(returnShipping === null ? (['COURIER_RETURN'] as const) : [])] };
}

/** The share of cash on delivery orders whose cash is collected, and the whole days from order to delivery. Null rate: too few finished orders. */
export function collectionOf(rows: readonly CashOrderRow[], paidThroughGateway: ReadonlySet<string>): { rate: number | null; transitDays: number | null; finished: number } {
  const cod = rows.filter((row) => row.shipments.length > 0 && paymentMethodOf(row, paidThroughGateway) === 'COD');
  const outcomes = summariseCourierOutcomes(cod.map((row) => ({ orderId: row.orderId, orderCreatedAt: row.createdAt, regionKey: null, regionName: null, products: [], shipments: row.shipments })));
  const days = outcomes.averageDeliveryDays.value;
  const returned = outcomes.returnToOriginRate.value;
  return { rate: outcomes.final < MIN_FINISHED_COD_ORDERS || returned === null ? null : 1 - returned, transitDays: days === null ? null : Math.round(days), finished: outcomes.final };
}
