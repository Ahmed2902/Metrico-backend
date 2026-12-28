/**
 * Break-even "what if" (AHM-296). Pure: no database, no clock.
 *
 * Today's per-order economics come from the Money statement of the window. The break-even ratio is the SAME formula as
 * AHM-249 (`variableCostRatio` for the store-wide variable costs, then (revenue - cost) / revenue - variable), so with no
 * change the scenario column equals the store's break-even ROAS exactly. A scenario only overrides what the merchant
 * typed; every number that does not depend on an override stays the same. Nothing here touches real data.
 *
 * A missing input is Unknown (null), never zero.
 */
import { variableCostRatio, type BreakEvenMissing } from './break-even.js';
import { adCostFactor, type Statement, type ValueState } from './money-statement.js';

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

export const WHAT_IF_INPUTS = ['price', 'productCost', 'shippingCost', 'paymentFees', 'otherCosts', 'shippingCharged', 'deliveryRate'] as const;
export type WhatIfInput = (typeof WHAT_IF_INPUTS)[number];

/** Per-order inputs. Null = Unknown. `deliveryRate` is a 0..1 fraction. */
export interface WhatIfInputs {
  price: number | null;
  productCost: number | null;
  shippingCost: number | null;
  paymentFees: number | null;
  otherCosts: number | null;
  shippingCharged: number | null;
  /** Loss on orders that never arrive (return loss), per placed order. */
  returnLoss: number | null;
  deliveryRate: number | null;
}

export type WhatIfOverrides = Partial<Record<WhatIfInput, number>>;

export interface WhatIfBaseline {
  inputs: WhatIfInputs;
  /** Where today's delivery rate comes from. */
  deliveryRateSource: 'COURIER_CONFIRMED' | 'NOT_SET';
  /** Store ROAS today: net revenue per 1 of ad spend. Null when ad spend is unknown or zero. */
  currentRoas: number | null;
  /** Set when the store counts sales without the VAT inside prices: price and shipping charged are then without it. */
  withoutTax?: true;
  /** What 1 of ad spend costs with the VAT the business does not get back. Left out: 1. */
  adCost?: number;
  orders: number;
  state: ValueState;
  missing: BreakEvenMissing[];
}

/**
 * Today's per-order numbers from a statement. A line that is not fully known is Unknown for the order, not a partial sum. With
 * `unreadableLines` the revenue is such a line: the readable part over all orders would be too low a price.
 */
export function baselineFromStatement(statement: Statement, delivery: { rate: number | null; courierConnected: boolean }, options: { unreadableLines?: boolean; taxNotRead?: boolean } = {}): WhatIfBaseline {
  const orders = statement.orders;
  const net = options.unreadableLines ? 0 : statement.revenue.netRevenue.knownAmount;
  const variable = variableCostRatio(statement, { unreadableLines: options.unreadableLines === true, taxNotRead: options.taxNotRead === true });
  const perOrder = (amount: number | null) => (orders > 0 && amount !== null ? round(amount / orders) : null);
  const cogs = statement.costs.cogs;
  const spend = statement.adSpend;
  const rate = delivery.courierConnected ? delivery.rate : null;
  return {
    inputs: {
      price: perOrder(orders > 0 && net > 0 ? net : null),
      productCost: perOrder(cogs.state === 'KNOWN' ? cogs.knownAmount : null),
      shippingCost: perOrder(statement.costs.shippingCost.state === 'KNOWN' ? statement.costs.shippingCost.knownAmount : null),
      paymentFees: perOrder(statement.costs.paymentFees.state === 'KNOWN' ? statement.costs.paymentFees.knownAmount : null),
      otherCosts: perOrder(statement.costs.otherCosts.state === 'KNOWN' ? statement.costs.otherCosts.knownAmount : null),
      shippingCharged: perOrder(statement.revenue.shippingCharged.state === 'KNOWN' ? statement.revenue.shippingCharged.knownAmount : null),
      returnLoss: perOrder(statement.costs.returnLoss.state === 'KNOWN' ? statement.costs.returnLoss.knownAmount : null),
      deliveryRate: rate === null ? null : round(rate, 4),
    },
    deliveryRateSource: rate === null ? 'NOT_SET' : 'COURIER_CONFIRMED',
    currentRoas: spend.state === 'KNOWN' && spend.knownAmount > 0 && net > 0 ? round(net / spend.knownAmount) : null,
    ...(statement.revenue.taxInPrices ? { withoutTax: true as const } : {}),
    ...(statement.adVat ? { adCost: adCostFactor(statement) } : {}),
    orders,
    state: variable.state,
    missing: variable.missing,
  };
}

export interface WhatIfResult {
  /** Revenue per order after the changes. */
  price: number | null;
  /** What one delivered order earns after product cost, shipping, fees, returns and other costs, before ads. */
  profitPerOrder: number | null;
  /** Profit per order as a share of its revenue. */
  contributionMargin: number | null;
  breakEvenRoas: number | null;
  breakEvenCpa: number | null;
  neverBreaksEven: boolean;
  /** ROAS today against break-even: positive = room to spare. Null when either is unknown. */
  roasHeadroom: number | null;
  /** The inputs that are Unknown, so the merchant knows why a number is empty. */
  unknownInputs: WhatIfInput[];
}

const MIN_USABLE_RATIO = 0.01;

/** One column: today, or today with overrides applied. */
export function evaluate(baseline: WhatIfBaseline, overrides: WhatIfOverrides = {}): WhatIfResult {
  const base = baseline.inputs;
  const pick = (key: WhatIfInput) => overrides[key] ?? base[key];
  const price = pick('price');
  const productCost = pick('productCost');
  const shipping = pick('shippingCost');
  const fees = pick('paymentFees');
  const other = pick('otherCosts');
  const charged = pick('shippingCharged');

  // Delivery rate moves return loss: every order that does not arrive costs what undelivered orders cost today. With a
  // known rate today, that is today's return loss per failed order; without one, the shipping already paid on it.
  let returnLoss = base.returnLoss;
  const rate = overrides.deliveryRate;
  if (rate !== undefined) {
    const failed = 1 - rate;
    if (base.deliveryRate !== null && base.deliveryRate < 1 && base.returnLoss !== null) {
      returnLoss = round((base.returnLoss / (1 - base.deliveryRate)) * failed, 4);
    } else if (shipping !== null) {
      returnLoss = round((base.returnLoss ?? 0) + failed * shipping, 4);
    } else {
      returnLoss = null;
    }
  }

  const values: Array<[WhatIfInput, number | null]> = [['price', price], ['productCost', productCost], ['shippingCost', shipping], ['paymentFees', fees], ['otherCosts', other], ['shippingCharged', charged]];
  const unknownInputs = values.filter(([, v]) => v === null).map(([k]) => k);
  if (returnLoss === null) unknownInputs.push('deliveryRate');

  if (unknownInputs.length > 0 || price === null || price <= 0 || productCost === null || shipping === null || fees === null || other === null || charged === null || returnLoss === null) {
    return { price, profitPerOrder: null, contributionMargin: null, breakEvenRoas: null, breakEvenCpa: null, neverBreaksEven: false, roasHeadroom: null, unknownInputs };
  }
  const profit = price - productCost - shipping - fees - other - returnLoss + charged;
  const ratio = profit / price;
  const never = ratio <= MIN_USABLE_RATIO;
  const adCost = baseline.adCost ?? 1;
  const roas = never ? null : round(adCost / ratio);
  return {
    price,
    profitPerOrder: round(profit),
    contributionMargin: round(ratio, 4),
    breakEvenRoas: roas,
    breakEvenCpa: never ? null : round((price * ratio) / adCost),
    neverBreaksEven: never,
    roasHeadroom: roas !== null && baseline.currentRoas !== null ? round(baseline.currentRoas - roas) : null,
    unknownInputs,
  };
}

export interface WhatIf {
  inputs: Array<{ key: WhatIfInput; today: number | null; scenario: number | null; changed: boolean; state: 'KNOWN' | 'ASSUMED' | 'UNKNOWN' }>;
  today: WhatIfResult;
  scenario: WhatIfResult;
  currentRoas: number | null;
  basis: string;
  missing: BreakEvenMissing[];
}

export function buildWhatIf(baseline: WhatIfBaseline, overrides: WhatIfOverrides): WhatIf {
  const today = evaluate(baseline);
  const scenario = evaluate(baseline, overrides);
  const inputs = WHAT_IF_INPUTS.map((key) => {
    const changed = overrides[key] !== undefined;
    const todayValue = baseline.inputs[key];
    return {
      key,
      today: todayValue,
      scenario: changed ? (overrides[key] as number) : todayValue,
      changed,
      // A delivery rate the merchant typed with no courier behind it is an assumption, and says so.
      state: (changed && key === 'deliveryRate' && baseline.deliveryRateSource === 'NOT_SET' ? 'ASSUMED' : todayValue === null && !changed ? 'UNKNOWN' : 'KNOWN') as 'KNOWN' | 'ASSUMED' | 'UNKNOWN',
    };
  });
  return {
    inputs,
    today,
    scenario,
    currentRoas: baseline.currentRoas,
    basis: `Today is the store average per order over the range. Break-even ROAS = 1 / (profit per order / revenue per order), the same formula as the break-even on campaigns. Changing an input changes only the numbers that depend on it; nothing here changes real data.${baseline.withoutTax ? ' Price and shipping charged are without VAT, so enter a new price without VAT too.' : ''}`,
    missing: baseline.missing,
  };
}

export const AD_TARGET_KINDS = ['roas', 'adSpend', 'adCostPerOrder', 'netProfit'] as const;
export type AdTargetKind = (typeof AD_TARGET_KINDS)[number];

/**
 * Ad plan for one scenario (the Finance scenarios table): type one of ROAS, ad spend, ad cost per order or the net profit you
 * want, and the others follow. Orders are the range's order count; profit per order is the scenario's profit before ads.
 * Fixed costs and one-offs are subtracted when known; if they are Unknown the planned net profit is Unknown, never a smaller guess.
 */
export function adPlan(input: { orders: number; price: number | null; profitPerOrder: number | null; fixedAndOneOff: number | null; /** What 1 of ad spend costs with its VAT. */ adCost?: number; target: { kind: AdTargetKind; value: number } }) {
  const { orders, price, profitPerOrder, fixedAndOneOff, target, adCost = 1 } = input;
  const empty = { roas: null, adSpend: null, adCostPerOrder: null, netProfit: null, netMargin: null };
  if (orders <= 0 || price === null || profitPerOrder === null) return empty;
  const revenue = orders * price;
  const before = orders * profitPerOrder;
  let spend: number | null;
  if (target.kind === 'roas') spend = target.value > 0 ? revenue / target.value : null;
  else if (target.kind === 'adSpend') spend = target.value;
  else if (target.kind === 'adCostPerOrder') spend = target.value * orders;
  else spend = (before - (fixedAndOneOff ?? 0) - target.value) / adCost;
  if (spend === null || spend < 0) return empty;
  const netProfit = fixedAndOneOff === null ? null : round(before - spend * adCost - fixedAndOneOff);
  return {
    roas: spend > 0 ? round(revenue / spend) : null,
    adSpend: round(spend),
    adCostPerOrder: round(spend / orders),
    netProfit: target.kind === 'netProfit' ? target.value : netProfit,
    netMargin: netProfit !== null && revenue > 0 ? round(netProfit / revenue, 4) : null,
  };
}
