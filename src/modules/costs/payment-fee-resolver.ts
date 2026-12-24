/**
 * Payment fees per order (AHM-181, 04.3). Pure: no database, no clock.
 *
 * - Shopify Payments: the fee Shopify actually charged (balance transactions), summed as Shopify reports it, including
 *   fee refunds as negative rows. Source ACTUAL.
 * - Any other gateway: the merchant's rule for that gateway, percent of the charged amount plus a fixed fee,
 *   effective on the order date. Source ESTIMATED.
 * - A Shopify Payments order with no actual fee yet (the payouts scope is not approved, or not synced) falls back to a
 *   rule for `shopify_payments` if the merchant set one, flagged so Data quality can ask them to approve the scope.
 * - Cash on delivery: the courier's own COD fee (source COURIER, label with the courier's name) when it reported one for
 *   the order's delivery shipments (AHM-211). It is the real charge, so it beats a merchant estimate. Without it the rule
 *   applies as before.
 * - Paymob or Kashier: the fee the gateway itself reported on its paid transactions for the order (source GATEWAY). It
 *   is the real charge, so it beats a merchant estimate. Paymob's callback carries no fee, so a Paymob order uses the
 *   merchant's rule, or is Unknown without one; the same happens when any paid transaction has no fee.
 * - A fee the courier or a gateway reported is for the whole order. When several gateway names match it, it is one line
 *   that names them all, never one line each.
 * - No rule: Unknown, never zero. No currency conversion.
 */
import { activeAt } from './cost-resolver.js';
import { courierLabel, isCodGateway, type CourierFeeResult } from './courier-fee-resolver.js';

export const SHOPIFY_PAYMENTS_KEY = 'shopify_payments';

export { gatewayKeyOf } from '../../lib/payment-gateway-key.js';

export type FeeSource = 'ACTUAL' | 'ESTIMATED' | 'COURIER' | 'GATEWAY' | 'UNKNOWN';
export type FeeUnknownReason = 'NO_RULE' | 'NO_AMOUNT' | 'CURRENCY_MISMATCH' | 'NO_GATEWAY_DATA';

export interface FeeRuleRow {
  gatewayKey: string;
  displayName: string;
  percent: number;
  fixedAmount: number;
  currencyCode: string;
  effectiveFrom: Date;
  effectiveUntil: Date | null;
  version: number;
}
export interface ActualFeeRow {
  sourceId: string;
  feeAmount: number;
  currencyCode: string;
  occurredAt: Date;
}
export type GatewayProvider = 'PAYMOB' | 'KASHIER';
/** A paid Paymob or Kashier transaction matched to the order. `fee` null means the gateway did not report one. */
export interface GatewayFeeRow {
  provider: GatewayProvider;
  fee: number | null;
  currencyCode: string | null;
}
export interface GatewayInput {
  gatewayKey: string;
  gatewayName: string;
  /** What this gateway processed, when Shopify said. */
  amount: number | null;
}
export interface PaymentFeeOrderInput {
  orderId: string;
  createdAt: Date;
  currencyCode: string;
  /** The amount originally charged: the current total plus anything refunded. Null when unknown. */
  chargedTotal: number | null;
  gateways: GatewayInput[];
  actualFees: ActualFeeRow[];
  /** The courier's cash-on-delivery fee for the order (AHM-211). Read only for orders paid by a COD gateway. */
  courierCodFee?: CourierFeeResult | null;
  /** Paid Paymob and Kashier transactions matched to the order (AHM-269), with the fee each gateway reported. */
  gatewayFees?: GatewayFeeRow[];
}

export interface FeeLine {
  gatewayKey: string;
  gatewayName: string;
  source: FeeSource;
  amount: number | null;
  currencyCode: string;
  reason: FeeUnknownReason | null;
  /** ACTUAL: how many Shopify records the amount sums. ESTIMATED: the rule version used. */
  basis: { actualRecords?: number; ruleVersion?: number; percent?: number; fixedAmount?: number; base?: number; courier?: string; courierShipments?: number; gatewayTransactions?: number };
  /** True when Shopify Payments had no actual fee and a rule stood in. */
  fallbackFromActual: boolean;
}
export interface ResolvedPaymentFees {
  orderId: string;
  lines: FeeLine[];
  /** Sum of known lines; null when any line is Unknown or there is no gateway data. */
  total: number | null;
  knownSubtotal: number;
  status: 'KNOWN' | 'INCOMPLETE';
}

const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

/** Which connected gateway a Shopify gateway name is, if any: `Paymob Accept` is Paymob, `Kashier` is Kashier. */
export function gatewayProviderOf(gatewayKey: string): GatewayProvider | null {
  if (gatewayKey.includes('paymob')) return 'PAYMOB';
  if (gatewayKey.includes('kashier')) return 'KASHIER';
  return null;
}

/** The fee the gateway reported for the order, when every paid transaction carries one in the order currency. */
function reportedGatewayFee(rows: GatewayFeeRow[] | undefined, provider: GatewayProvider | null, currencyCode: string) {
  if (!provider || !rows) return null;
  const mine = rows.filter((r) => r.provider === provider);
  if (mine.length === 0 || mine.some((r) => r.fee === null || r.currencyCode !== currencyCode)) return null;
  return { amount: round(mine.reduce((sum, r) => sum + r.fee!, 0)), transactions: mine.length };
}

export function ruleAt(rules: FeeRuleRow[], key: string, at: Date): FeeRuleRow | null {
  let best: FeeRuleRow | null = null;
  for (const rule of rules) {
    if (rule.gatewayKey !== key || !activeAt(rule, at)) continue;
    if (!best || rule.effectiveFrom.getTime() > best.effectiveFrom.getTime()) best = rule;
  }
  return best;
}

export function resolveOrderPaymentFees(order: PaymentFeeOrderInput, rules: FeeRuleRow[]): ResolvedPaymentFees {
  const lines: FeeLine[] = [];
  const unknown = (g: { gatewayKey: string; gatewayName: string }, reason: FeeUnknownReason, fallback = false): FeeLine => ({
    gatewayKey: g.gatewayKey,
    gatewayName: g.gatewayName,
    source: 'UNKNOWN',
    amount: null,
    currencyCode: order.currencyCode,
    reason,
    basis: {},
    fallbackFromActual: fallback,
  });

  const hasActual = order.actualFees.length > 0;
  const gateways = [...order.gateways];
  if (hasActual && !gateways.some((g) => g.gatewayKey === SHOPIFY_PAYMENTS_KEY))
    gateways.unshift({ gatewayKey: SHOPIFY_PAYMENTS_KEY, gatewayName: 'Shopify Payments', amount: null });

  if (gateways.length === 0) {
    return { orderId: order.orderId, lines: [unknown({ gatewayKey: '', gatewayName: '' }, 'NO_GATEWAY_DATA')], total: null, knownSubtotal: 0, status: 'INCOMPLETE' };
  }

  // Lines of fees reported for the whole order: the courier's COD fee, and one per connected gateway.
  const reportedLines = new Map<'COD' | GatewayProvider, FeeLine>();
  const pushReported = (key: 'COD' | GatewayProvider, line: FeeLine) => {
    const first = reportedLines.get(key);
    if (first) {
      first.gatewayName = `${first.gatewayName} + ${line.gatewayName}`;
      return;
    }
    reportedLines.set(key, line);
    lines.push(line);
  };

  for (const g of gateways) {
    if (g.gatewayKey === SHOPIFY_PAYMENTS_KEY && hasActual) {
      const currencies = new Set(order.actualFees.map((f) => f.currencyCode));
      if (currencies.size > 1 || !currencies.has(order.currencyCode)) {
        lines.push(unknown(g, 'CURRENCY_MISMATCH'));
        continue;
      }
      lines.push({
        gatewayKey: g.gatewayKey,
        gatewayName: g.gatewayName,
        source: 'ACTUAL',
        amount: round(order.actualFees.reduce((sum, f) => sum + f.feeAmount, 0)),
        currencyCode: order.currencyCode,
        reason: null,
        basis: { actualRecords: order.actualFees.length },
        fallbackFromActual: false,
      });
      continue;
    }

    if (order.courierCodFee?.status === 'KNOWN' && order.courierCodFee.amount !== null && isCodGateway(g.gatewayKey)) {
      pushReported('COD', {
        gatewayKey: g.gatewayKey,
        gatewayName: g.gatewayName,
        source: 'COURIER',
        amount: order.courierCodFee.amount,
        currencyCode: order.currencyCode,
        reason: null,
        basis: { courier: courierLabel(order.courierCodFee.provider), courierShipments: order.courierCodFee.shipments },
        fallbackFromActual: false,
      });
      continue;
    }

    const provider = gatewayProviderOf(g.gatewayKey);
    const reported = reportedGatewayFee(order.gatewayFees, provider, order.currencyCode);
    if (provider && reported) {
      pushReported(provider, {
        gatewayKey: g.gatewayKey,
        gatewayName: g.gatewayName,
        source: 'GATEWAY',
        amount: reported.amount,
        currencyCode: order.currencyCode,
        reason: null,
        basis: { gatewayTransactions: reported.transactions },
        fallbackFromActual: false,
      });
      continue;
    }

    const fallback = g.gatewayKey === SHOPIFY_PAYMENTS_KEY;
    const rule = ruleAt(rules, g.gatewayKey, order.createdAt);
    if (!rule) {
      lines.push(unknown(g, 'NO_RULE', fallback));
      continue;
    }
    if (rule.currencyCode !== order.currencyCode) {
      lines.push(unknown(g, 'CURRENCY_MISMATCH', fallback));
      continue;
    }
    // One gateway carries the whole charge; with several, the split is only used when Shopify gave amounts.
    const base = g.amount ?? (gateways.length === 1 ? order.chargedTotal : null);
    // A rule of 0% and 0 is zero whatever the amount. A fixed fee is not: with several gateways, this one may have failed.
    const free = rule.percent === 0 && rule.fixedAmount === 0;
    if (base === null && !free) {
      lines.push(unknown(g, 'NO_AMOUNT', fallback));
      continue;
    }
    lines.push({
      gatewayKey: g.gatewayKey,
      gatewayName: g.gatewayName,
      source: 'ESTIMATED',
      amount: base === null ? 0 : round((base * rule.percent) / 100 + rule.fixedAmount),
      currencyCode: order.currencyCode,
      reason: null,
      basis: { ruleVersion: rule.version, percent: rule.percent, fixedAmount: rule.fixedAmount, ...(base === null ? {} : { base }) },
      fallbackFromActual: fallback,
    });
  }

  const known = lines.filter((l) => l.amount !== null);
  const knownSubtotal = round(known.reduce((sum, l) => sum + (l.amount ?? 0), 0));
  const complete = known.length === lines.length;
  return { orderId: order.orderId, lines, total: complete ? knownSubtotal : null, knownSubtotal, status: complete ? 'KNOWN' : 'INCOMPLETE' };
}

/** Totals over many orders. Unknown orders are counted by gateway, never added as zero. */
export function summarisePaymentFees(orders: ResolvedPaymentFees[]) {
  let actual = 0;
  let estimated = 0;
  let courier = 0;
  let gateway = 0;
  let knownOrders = 0;
  let fallbackOrders = 0;
  const unknownByGateway = new Map<string, { gatewayKey: string; gatewayName: string; orders: number; reason: FeeUnknownReason }>();
  let noGatewayData = 0;
  for (const order of orders) {
    if (order.status === 'KNOWN') knownOrders += 1;
    let fellBack = false;
    for (const line of order.lines) {
      if (line.source === 'ACTUAL') actual += line.amount ?? 0;
      else if (line.source === 'ESTIMATED') estimated += line.amount ?? 0;
      else if (line.source === 'COURIER') courier += line.amount ?? 0;
      else if (line.source === 'GATEWAY') gateway += line.amount ?? 0;
      else if (line.reason === 'NO_GATEWAY_DATA') noGatewayData += 1;
      else {
        const key = `${line.gatewayKey}|${line.reason}`;
        const entry = unknownByGateway.get(key) ?? { gatewayKey: line.gatewayKey, gatewayName: line.gatewayName, orders: 0, reason: line.reason! };
        entry.orders += 1;
        unknownByGateway.set(key, entry);
      }
      if (line.fallbackFromActual) fellBack = true;
    }
    if (fellBack) fallbackOrders += 1;
  }
  return {
    orders: orders.length,
    knownOrders,
    unknownOrders: orders.length - knownOrders,
    actual: round(actual),
    estimated: round(estimated),
    /** COD fees the courier reported (real charges, like Actual, but from the courier). */
    courier: round(courier),
    /** Fees Paymob or Kashier reported on their own transactions (real charges, like Actual). */
    gateway: round(gateway),
    knownSubtotal: round(actual + estimated + courier + gateway),
    /** Null when any order's fee is unknown: the total would understate. Use knownSubtotal with the counts. */
    total: knownOrders === orders.length ? round(actual + estimated + courier + gateway) : null,
    fallbackOrders,
    noGatewayData,
    unknownByGateway: [...unknownByGateway.values()].sort((a, b) => b.orders - a.orders),
  };
}
