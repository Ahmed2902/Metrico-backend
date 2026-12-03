import { storeDate } from '../intelligence/intelligence.dates.js';

/*
 * Canonical Shopify order facts (contract v1, AHM-9 / AHM-11 / AHM-62).
 *
 * One interpretation of a Shopify order for every downstream consumer. Order
 * existence, payment, fulfillment, cancellation, refunds, demand eligibility,
 * revenue eligibility and revenue state are separate facts (COM-01).
 *
 * Out of the Shopify-only contract: courier-backed rules REV-01, REV-05, REV-06
 * and TZ-05. Shopify fulfillment is never treated as courier delivery.
 * Missing source facts stay `null` / UNKNOWN and are never coerced to a
 * positive assertion or zero (COM-12).
 */

export const ORDER_FACTS_CONTRACT_VERSION = 1;

export type ExistenceFact = 'GENUINE' | 'TEST' | 'UNKNOWN';
export type PaymentFact =
  'PAID' | 'PARTIALLY_PAID' | 'PENDING' | 'UNPAID' | 'REFUNDED' | 'VOIDED' | 'UNKNOWN';
export type RefundFact = 'NONE' | 'PARTIAL' | 'FULL' | 'UNKNOWN';
export type RevenueState =
  | 'ASSUMED' // no courier connected: positive revenue at Shopify order creation (REV-02)
  | 'PENDING_UNVERIFIED' // courier connected, no verified matched outcome yet
  | 'DELIVERED' // verified courier-confirmed delivery (Phase 2 evidence only)
  | 'EXCLUDED' // test, cancelled, returned or explicitly failed
  | 'UNKNOWN'; // required source facts are missing

/** Courier context supplied by the caller; the Shopify-only slice uses NOT_CONNECTED. */
export interface CourierContext {
  connected: boolean;
  /** Verified matched courier outcome, if any. Fulfillment status is never used for this. */
  verifiedOutcome?: 'DELIVERED' | 'RETURNED' | 'CANCELLED' | 'FAILED' | null;
  /** The order was already Assumed before the courier connected; it stays Assumed (REV-02). */
  assumedBeforeConnection?: boolean;
}

export interface OrderFactsInput {
  shopifyOrderId: string;
  shopifyCreatedAt: Date;
  cancelledAt: Date | null;
  isTest: boolean | null;
  isB2B: boolean | null;
  displayFinancialStatus: string | null;
  displayFulfillmentStatus: string | null;
  currencyCode: string | null;
  total: number | null;
  refundedTotal: number | null;
  timezone: string;
  courier?: CourierContext;
}

export interface OrderFacts {
  contractVersion: typeof ORDER_FACTS_CONTRACT_VERSION;
  shopifyOrderId: string;
  existence: ExistenceFact;
  isB2B: boolean | null;
  payment: PaymentFact;
  cancelled: boolean;
  refund: RefundFact;
  /** Shopify fulfillment as reported; informational only, never delivery proof. */
  shopifyFulfillment: string | null;
  /** Inventory demand: every genuine order except tests; independent of payment, cancellation and courier. null = Unknown. */
  demandEligible: boolean | null;
  /** Revenue eligibility is a separate decision. null = Unknown. */
  revenueEligible: boolean | null;
  revenueState: RevenueState;
  /** Instant positive Assumed/Expected revenue starts: the Shopify order-created time, no waiting cutoff. */
  assumedAt: Date | null;
  /** Original-order cohort date in the store timezone (REV-04). */
  cohortDate: string;
  /** Reasons that explain the state; useful for data-quality surfaces and audits. */
  reasons: string[];
}

const PAYMENT_MAP: Record<string, PaymentFact> = {
  PAID: 'PAID',
  PARTIALLY_PAID: 'PARTIALLY_PAID',
  PENDING: 'PENDING',
  AUTHORIZED: 'PENDING',
  EXPIRED: 'UNPAID',
  UNPAID: 'UNPAID',
  REFUNDED: 'REFUNDED',
  PARTIALLY_REFUNDED: 'PAID',
  VOIDED: 'VOIDED',
};

export function classifyPayment(status: string | null): PaymentFact {
  if (!status) return 'UNKNOWN';
  return PAYMENT_MAP[status.toUpperCase()] ?? 'UNKNOWN';
}

export function classifyRefund(
  financialStatus: string | null,
  total: number | null,
  refundedTotal: number | null,
): RefundFact {
  if (refundedTotal === null) {
    const status = financialStatus?.toUpperCase();
    if (status === 'REFUNDED') return 'FULL';
    if (status === 'PARTIALLY_REFUNDED') return 'PARTIAL';
    return 'UNKNOWN';
  }
  if (refundedTotal <= 0) return 'NONE';
  if (total === null) return 'PARTIAL';
  return refundedTotal >= total ? 'FULL' : 'PARTIAL';
}

export function deriveOrderFacts(input: OrderFactsInput): OrderFacts {
  const reasons: string[] = [];
  const courier = input.courier ?? { connected: false };
  const existence: ExistenceFact =
    input.isTest === null ? 'UNKNOWN' : input.isTest ? 'TEST' : 'GENUINE';
  const payment = classifyPayment(input.displayFinancialStatus);
  const cancelled = input.cancelledAt !== null;
  const refund = classifyRefund(input.displayFinancialStatus, input.total, input.refundedTotal);

  // Demand (COM-02, COM-03, COM-09, INV-11): genuine orders count; payment/cancellation/courier never suppress it.
  const demandEligible = existence === 'UNKNOWN' ? null : existence === 'GENUINE';
  if (existence === 'TEST') reasons.push('TEST_ORDER_EXCLUDED');
  if (existence === 'UNKNOWN') reasons.push('TEST_CLASSIFICATION_UNKNOWN');

  // Revenue (REV-02/03): separate from demand and payment.
  let revenueEligible: boolean | null;
  let revenueState: RevenueState;
  const outcome = courier.verifiedOutcome ?? null;

  if (existence === 'UNKNOWN') {
    revenueEligible = null;
    revenueState = 'UNKNOWN';
  } else if (existence === 'TEST') {
    revenueEligible = false;
    revenueState = 'EXCLUDED';
  } else if (cancelled) {
    revenueEligible = false;
    revenueState = 'EXCLUDED';
    reasons.push('CANCELLED');
  } else if (outcome === 'RETURNED' || outcome === 'CANCELLED' || outcome === 'FAILED') {
    revenueEligible = false;
    revenueState = 'EXCLUDED';
    reasons.push(`COURIER_${outcome}`);
  } else if (outcome === 'DELIVERED') {
    revenueEligible = true;
    revenueState = 'DELIVERED';
  } else if (!courier.connected || courier.assumedBeforeConnection) {
    revenueEligible = true;
    revenueState = 'ASSUMED';
    reasons.push(
      courier.assumedBeforeConnection ? 'ASSUMED_BEFORE_COURIER_CONNECTED' : 'NO_COURIER_CONNECTED',
    );
  } else {
    revenueEligible = true;
    revenueState = 'PENDING_UNVERIFIED';
    reasons.push('COURIER_CONNECTED_UNMATCHED');
  }

  if (payment === 'UNKNOWN') reasons.push('PAYMENT_STATUS_UNKNOWN');
  if (refund === 'UNKNOWN') reasons.push('REFUND_EVIDENCE_UNKNOWN');
  if (cancelled && outcome === 'DELIVERED') reasons.push('CANCELLATION_DELIVERY_CONFLICT'); // COM-10
  if (input.displayFulfillmentStatus && outcome === null && courier.connected)
    reasons.push('FULFILLMENT_IS_NOT_DELIVERY');

  return {
    contractVersion: ORDER_FACTS_CONTRACT_VERSION,
    shopifyOrderId: input.shopifyOrderId,
    existence,
    isB2B: input.isB2B,
    payment,
    cancelled,
    refund,
    shopifyFulfillment: input.displayFulfillmentStatus,
    demandEligible,
    revenueEligible,
    revenueState,
    assumedAt: revenueState === 'ASSUMED' ? input.shopifyCreatedAt : null,
    cohortDate: storeDate(input.shopifyCreatedAt, input.timezone),
    reasons,
  };
}

/*
 * Store-scoped identity and edits (COM-06, COM-07): the canonical key is
 * (storeId, shopifyOrderId). An edit replaces current source facts on the same
 * identity; it never creates a second order.
 */
export function canonicalOrderKey(storeId: string, shopifyOrderId: string): string {
  return `${storeId}:${shopifyOrderId}`;
}

export function applyOrderEdit<T extends { shopifyOrderId: string }>(
  existing: Map<string, T>,
  storeId: string,
  incoming: T,
): Map<string, T> {
  const next = new Map(existing);
  next.set(canonicalOrderKey(storeId, incoming.shopifyOrderId), incoming);
  return next;
}
