/**
 * Turns the resolved costs, line economics, shipping and fee rows of one order into the numbers the Money in & out
 * statement adds up (AHM-184). Pure. An order that is cancelled, a test, or not in the store currency never gets here:
 * the service counts those and leaves them out of every amount.
 */
import { isCodGateway } from '../costs/index.js';
import type { ResolvedOrderCosts } from '../costs/index.js';
import type { ResolvedShipping, ResolvedPaymentFees } from '../costs/index.js';
import { knownValue, measure, unknownValue, type Measure, type OrderMoney } from './money-statement.js';

const add = (a: Measure, b: Measure): Measure => ({ amount: a.amount + b.amount, known: a.known + b.known, total: a.total + b.total });
const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

export interface EconomicsLine {
  revenue: { status: 'KNOWN' | 'UNKNOWN'; gross: number | null; afterDiscounts: number | null; refunded: number | null; tax?: number | null };
  cogs: { status: 'KNOWN' | 'UNKNOWN'; net: number | null };
}

export function orderMoney(input: {
  date: string;
  lines: EconomicsLine[];
  /** Money given back without naming a product (`refundedOnOrder`). Null when it cannot be read. */
  refundedOnOrder: number | null;
  /** Only for a store that counts sales without the tax inside prices: Shopify's tax of the order now, on products and shipping. Null when not read. */
  taxCollected?: number | null;
  costs: ResolvedOrderCosts;
  shipping: Pick<ResolvedShipping, 'charged' | 'cost' | 'status' | 'source'> | null;
  fees: Pick<ResolvedPaymentFees, 'lines'> | null;
}): OrderMoney {
  let gross = measure();
  let discounts = measure();
  let refunds = measure();
  const withoutTax = input.taxCollected !== undefined;
  let taxInPrices = measure();
  let cogsUnit = measure();
  for (const line of input.lines) {
    const complete = line.revenue.status === 'KNOWN' && line.revenue.gross !== null && line.revenue.afterDiscounts !== null;
    if (complete) {
      gross = add(gross, knownValue(line.revenue.gross!));
      discounts = add(discounts, knownValue(round(line.revenue.gross! - line.revenue.afterDiscounts!)));
      refunds = add(refunds, knownValue(line.revenue.refunded ?? 0));
      taxInPrices = add(taxInPrices, knownValue(line.revenue.tax ?? 0));
    } else {
      gross = add(gross, unknownValue());
      discounts = add(discounts, unknownValue());
      refunds = add(refunds, unknownValue());
      taxInPrices = add(taxInPrices, unknownValue());
    }
    cogsUnit = add(cogsUnit, line.cogs.status === 'KNOWN' && line.cogs.net !== null ? knownValue(line.cogs.net) : unknownValue());
  }
  // No product carries it (REV-09), but the store's sales are lower by it.
  if (input.refundedOnOrder !== 0) refunds = add(refunds, input.refundedOnOrder === null ? unknownValue() : knownValue(input.refundedOnOrder));

  let cogsCustom = measure();
  const other: Record<string, number> = {};
  let otherUnknown = 0;
  let otherTotal = 0;
  const items = [...input.costs.lines.flatMap((l) => l.items), ...input.costs.orderItems];
  for (const item of items) {
    if (item.category === 'COGS') {
      cogsCustom = add(cogsCustom, item.amount === null ? unknownValue() : knownValue(item.amount));
    } else {
      otherTotal += 1;
      if (item.amount === null) otherUnknown += 1;
      else other[item.category] = round((other[item.category] ?? 0) + item.amount);
    }
  }

  const charged = input.shipping?.charged ?? null;
  const shippingCharged = charged === null ? unknownValue() : knownValue(charged);
  const shippingCost = input.shipping && input.shipping.status === 'KNOWN' && input.shipping.cost !== null ? knownValue(input.shipping.cost) : unknownValue();

  let feesActual = measure();
  let feesEstimated = measure();
  let codFee = measure();
  if (!input.fees) feesEstimated = unknownValue();
  else
    for (const line of input.fees.lines) {
      // The courier's own COD fee (AHM-274) and the fee Paymob or Kashier reported are real charges, so they are actual.
      if ((line.source === 'ACTUAL' || line.source === 'COURIER' || line.source === 'GATEWAY') && line.amount !== null) feesActual = add(feesActual, knownValue(line.amount));
      else if (line.source === 'ESTIMATED' && line.amount !== null) feesEstimated = add(feesEstimated, knownValue(line.amount));
      else feesEstimated = add(feesEstimated, unknownValue());
      // The cash-on-delivery gateway's fee, whatever its source, so cost per delivered order can show it apart.
      if (isCodGateway(line.gatewayKey)) codFee = add(codFee, line.amount !== null ? knownValue(line.amount) : unknownValue());
    }
  if (input.fees && input.fees.lines.length === 0) feesEstimated = unknownValue();

  return {
    date: input.date,
    grossSales: gross,
    discounts,
    refunds,
    ...(withoutTax ? { taxInPrices, taxCollected: input.taxCollected === null ? unknownValue() : knownValue(input.taxCollected!) } : {}),
    shippingCharged,
    shippingCost,
    shippingSource: input.shipping?.source ?? 'UNKNOWN',
    cogsUnit,
    cogsCustom,
    paymentFeesActual: feesActual,
    paymentFeesEstimated: feesEstimated,
    codFee,
    otherCosts: other,
    otherCostsUnknown: otherUnknown,
    otherCostsTotal: otherTotal,
  };
}

const complete = (m: Measure) => m.total > 0 && m.known === m.total;

/**
 * One order's net revenue and contribution (before ads and return loss), from the same figures the statement adds up.
 * Each is null unless every input behind it is known: a missing cost never makes an order look more profitable.
 */
export function orderValues(o: OrderMoney): { netRevenue: number | null; contribution: number | null } {
  if (!complete(o.grossSales) || !complete(o.discounts) || !complete(o.refunds) || (o.taxInPrices && !complete(o.taxInPrices))) return { netRevenue: null, contribution: null };
  const netRevenue = round(o.grossSales.amount - o.discounts.amount - o.refunds.amount - (o.taxInPrices?.amount ?? 0));
  const fees = add(o.paymentFeesActual, o.paymentFeesEstimated);
  const cogs = add(o.cogsUnit, o.cogsCustom);
  const costsKnown = complete(o.shippingCharged) && complete(o.shippingCost) && complete(fees) && complete(o.cogsUnit) && (o.cogsCustom.total === 0 || complete(o.cogsCustom)) && o.otherCostsUnknown === 0;
  if (!costsKnown) return { netRevenue, contribution: null };
  return { netRevenue, contribution: round(netRevenue + o.shippingCharged.amount - cogs.amount - o.shippingCost.amount - fees.amount - Object.values(o.otherCosts).reduce((sum, v) => sum + v, 0)) };
}

/** Shipping, payment fees and other per-order costs, without any product cost: what an order costs in cash besides its goods. Null when one is Unknown. */
export function orderCashCosts(o: OrderMoney): number | null {
  const fees = add(o.paymentFeesActual, o.paymentFeesEstimated);
  if (!complete(o.shippingCost) || !complete(fees) || o.otherCostsUnknown > 0) return null;
  return round(o.shippingCost.amount + fees.amount + Object.values(o.otherCosts).reduce((sum, v) => sum + v, 0));
}

/** What makes `orderCashCosts` null: a fee the courier did not give, the merchant's own shipping cost, or another cost. Empty when it is known. */
export function unknownCashCosts(o: OrderMoney): Array<'COURIER_SHIPPING' | 'SHIPPING' | 'OTHER'> {
  const shippingKnown = complete(o.shippingCost);
  // The rest, judged as if shipping were known.
  const other = orderCashCosts(shippingKnown ? o : { ...o, shippingCost: knownValue(0) }) === null;
  return [...(shippingKnown ? [] : [o.shippingSource === 'COURIER' ? ('COURIER_SHIPPING' as const) : ('SHIPPING' as const)]), ...(other ? (['OTHER'] as const) : [])];
}

/**
 * The confirmed return shipping recorded on an order. Undefined when none is recorded, null when one is there without proof, or
 * in another currency.
 */
export function recordedReturnShipping(costs: ReadonlyArray<{ component: string; amount: number | null; currency: string; evidenced: boolean; confirmed: boolean }>, currency: string): number | null | undefined {
  const entries = costs.filter((c) => c.component === 'RETURN_SHIPPING' && c.confirmed);
  if (entries.length === 0) return undefined;
  return entries.some((c) => c.amount === null || !c.evidenced || c.currency !== currency) ? null : round(entries.reduce((sum, c) => sum + c.amount!, 0));
}
