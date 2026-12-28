/**
 * Break-even ROAS and CPA from the merchant's real costs (AHM-249, project 12). Pure: no database, no clock.
 *
 * Revenue basis: product net revenue (after discounts, minus refunds, no tax), the same basis as the canonical per-line
 * economics and the Money statement. Everything is per 1 of that revenue.
 *
 *   contribution ratio of product p  =  (revenue_p - cogs_p) / revenue_p  -  V  -  L_p
 *   V = (shipping cost + payment fees + other costs - shipping charged) / net revenue
 *   L_p = return loss of the orders that carry product p / revenue_p
 *
 * V is the store's other variable cost per 1 of product revenue, taken from the Money statement of the same window, so a
 * revenue-weighted sum over all products gives exactly the statement's contribution before ads. Return loss is not spread
 * evenly: a product the courier brings back often carries more of it (AHM-266), so it is taken per product, each order's
 * return loss shared over its lines by revenue. Break-even ROAS is 1 / ratio: spending 1 on ads must bring back 1 / ratio
 * of revenue for the contribution to pay the ad cost.
 *
 * A missing cost is Unknown, never zero. When anything that matters is missing the result says what.
 */
import type { Line, Statement, ValueState } from './money-statement.js';

/** Fewer genuine orders than this and the store-wide cost ratio is too noisy to call Known. */
export const MIN_ORDERS_FOR_COST_RATIO = 20;
/** Share of an entity's spend that must sit on mapped products before the result can be Known. */
export const KNOWN_COVERED_SPEND_SHARE = 0.9;
/** Below this share the result is Unknown rather than a number built from a small part of the spend. */
export const MIN_COVERED_SPEND_SHARE = 0.5;
/** A ratio at or below this cannot break even at any sensible ROAS. */
export const MIN_USABLE_RATIO = 0.01;

export interface BreakEvenMissing {
  code: 'NO_MAPPED_PRODUCTS' | 'NO_SALES' | 'PRODUCT_COST_MISSING' | 'VARIABLE_COSTS_MISSING' | 'FEW_ORDERS' | 'UNMAPPED_SPEND' | 'AD_SPEND_BY_AD_UNAVAILABLE' | 'MARGIN_NOT_POSITIVE' | 'NO_REVENUE' | 'RECALCULATING' | 'TAX_NOT_READ' | 'UNREADABLE_LINES';
  message: string;
}

const worst = (...states: ValueState[]): ValueState => (states.includes('UNKNOWN') ? 'UNKNOWN' : states.includes('PARTIAL') ? 'PARTIAL' : 'KNOWN');
const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;

export interface StoreVariableCosts {
  /** Other variable cost per 1 of product revenue, or null when it cannot be worked out. Without return loss when it is taken per product. */
  ratio: number | null;
  /** True when return loss is left out of `ratio` because each product carries its own. */
  returnLossPerProduct: boolean;
  state: ValueState;
  missing: BreakEvenMissing[];
  orders: number;
  netRevenue: number;
  /** Average product revenue per order, the base for break-even CPA. Null without orders. */
  averageOrderRevenue: number | null;
}

function lineParts(statement: Statement) {
  const lines: Array<[string, Line]> = [
    ['shipping cost', statement.costs.shippingCost],
    ['payment fees', statement.costs.paymentFees],
    ['return loss', statement.costs.returnLoss],
    ['other costs', statement.costs.otherCosts],
  ];
  return lines;
}

/**
 * The store-wide variable cost ratio from the Money statement of a window. With `returnLossPerProduct` the return-loss
 * amount is left out of the ratio (each product carries its own), but its Known / Partial state still counts. With
 * `unreadableLines` the statement's revenue leaves out lines that cannot be read, so the ratio is Partial at best. `taxNotRead`
 * says the same for orders whose tax is missing (`taxNotReadIn`), and is the reason given when both apply.
 */
export function variableCostRatio(statement: Statement, options: { returnLossPerProduct?: boolean; unreadableLines?: boolean; taxNotRead?: boolean } = {}): StoreVariableCosts {
  const returnLossPerProduct = options.returnLossPerProduct === true;
  const netRevenue = statement.revenue.netRevenue.knownAmount;
  const orders = statement.orders;
  const missing: BreakEvenMissing[] = [];
  if (orders === 0 || netRevenue <= 0) {
    return { ratio: null, returnLossPerProduct, state: 'UNKNOWN', missing: [{ code: 'NO_REVENUE', message: 'There is no revenue in the window to work a cost ratio from.' }], orders, netRevenue, averageOrderRevenue: null };
  }
  const parts = lineParts(statement);
  const states: ValueState[] = parts.map(([, line]) => line.state);
  const unknownNames = parts.filter(([, line]) => line.state !== 'KNOWN').map(([name]) => name);
  if (unknownNames.length > 0) {
    missing.push({ code: 'VARIABLE_COSTS_MISSING', message: `Not fully known yet: ${unknownNames.join(', ')}.` });
  }
  if (statement.revenue.shippingCharged.state !== 'KNOWN') states.push(statement.revenue.shippingCharged.state);
  // The costs of an order whose revenue cannot be read are in the ratio and its revenue is not, so the ratio is an estimate.
  if (options.taxNotRead) {
    states.push('PARTIAL');
    missing.push({ code: 'TAX_NOT_READ', message: 'The tax in the prices or the shipping of some orders is not read from Shopify yet, so the cost ratio is an estimate.' });
  } else if (options.unreadableLines) {
    states.push('PARTIAL');
    missing.push({ code: 'UNREADABLE_LINES', message: 'Some order lines cannot be read after their discounts and refunds, so the cost ratio is an estimate.' });
  }
  if (orders < MIN_ORDERS_FOR_COST_RATIO) {
    states.push('PARTIAL');
    missing.push({ code: 'FEW_ORDERS', message: `Only ${orders} orders in the window; the cost ratio needs at least ${MIN_ORDERS_FOR_COST_RATIO} to be firm.` });
  }
  // Each part contributes what is known. An entirely unknown set of parts leaves nothing to rely on.
  const allUnknown = parts.every(([, line]) => line.state === 'UNKNOWN');
  const counted = returnLossPerProduct ? parts.filter(([name]) => name !== 'return loss') : parts;
  const known = counted.reduce((sum, [, line]) => sum + line.knownAmount, 0) - statement.revenue.shippingCharged.knownAmount;
  const ratio = allUnknown ? null : round(known / netRevenue);
  return {
    ratio,
    returnLossPerProduct,
    state: ratio === null ? 'UNKNOWN' : worst(...states),
    missing,
    orders,
    netRevenue,
    averageOrderRevenue: round(netRevenue / orders, 2),
  };
}

/** Whether a Money answer has orders whose tax, on lines or shipping, is not read (docs/SALES_WITHOUT_TAX.md). */
export const taxNotReadIn = (statement: { dataQuality?: ReadonlyArray<{ code: string }> }) => statement.dataQuality?.some((item) => item.code === 'TAX_NOT_READ') === true;

/** One product's sums over a window, from the canonical per-line economics. Sums count only lines with revenue AND cost known. */
export interface ProductEconomics {
  productId: string;
  lines: number;
  knownLines: number;
  /** Revenue and cost over the known lines. */
  revenue: number;
  cogs: number;
  /** Revenue of all lines whose revenue is known, used as the weight. */
  weightRevenue: number;
  /** Return loss recognised on the orders that carry this product, shared over their lines by revenue. Leave out (0) when it is not taken per product. */
  returnLoss?: number;
  /** Lines whose stored row waits to be rebuilt after a switch of the line rule. Not in any sum above. */
  recalculatingLines?: number;
  /** Lines whose net revenue cannot be read (docs/ORDER_DISCOUNTS.md). */
  unreadableLines?: number;
  /** Of `unreadableLines`, those whose tax is not read (docs/SALES_WITHOUT_TAX.md). */
  taxNotReadLines?: number;
}

/** Break-even when 1 of reported spend costs the business more than 1 (`adCostFactor`). */
export const withAdCost = (result: BreakEven, adCost: number): BreakEven =>
  adCost === 1 ? result : { ...result, roas: result.roas === null ? null : round(result.roas * adCost, 2), cpa: result.cpa === null ? null : round(result.cpa / adCost, 2) };

export interface ProductContribution {
  productId: string;
  weight: number;
  /** (revenue - cost) / revenue over the known lines, or null. */
  grossRatio: number | null;
  /** This product's own return loss per 1 of its revenue. Zero when none is recorded. */
  returnLossRatio: number;
  contributionRatio: number | null;
  state: ValueState;
  /** Lines with a missing revenue or cost. */
  unknownLines: number;
  /** Why the ratios are null when it is not a missing cost. */
  unknownReason: 'RECALCULATING' | 'TAX_NOT_READ' | 'UNREADABLE_LINES' | null;
  /** What 1 of ad spend costs with the VAT the business does not get back. Left out: 1. */
  adCost?: number;
}

export function productContribution(row: ProductEconomics, variable: Pick<StoreVariableCosts, 'ratio' | 'state'>): ProductContribution {
  const unknownLines = row.lines - row.knownLines;
  const unknownReason = (row.recalculatingLines ?? 0) > 0 ? ('RECALCULATING' as const) : (row.taxNotReadLines ?? 0) > 0 ? ('TAX_NOT_READ' as const) : (row.unreadableLines ?? 0) > 0 ? ('UNREADABLE_LINES' as const) : null;
  const gross = unknownReason === null && row.knownLines > 0 && row.revenue > 0 ? round((row.revenue - row.cogs) / row.revenue) : null;
  const returnLossRatio = row.revenue > 0 && row.returnLoss ? round(row.returnLoss / row.revenue) : 0;
  const ratio = gross !== null && variable.ratio !== null ? round(gross - variable.ratio - returnLossRatio) : null;
  const ownState: ValueState = gross === null ? 'UNKNOWN' : unknownLines === 0 ? 'KNOWN' : 'PARTIAL';
  return {
    productId: row.productId,
    weight: row.weightRevenue,
    grossRatio: gross,
    returnLossRatio,
    contributionRatio: ratio,
    state: ratio === null ? 'UNKNOWN' : worst(ownState, variable.state),
    unknownLines,
    unknownReason,
  };
}

export interface BreakEven {
  /** 1 / marginRatio. Null when the margin is unknown or not positive. */
  roas: number | null;
  /** Average order revenue × marginRatio: the most one order may cost in ads. Null when unknown. */
  cpa: number | null;
  /** Contribution before ad spend per 1 of revenue, weighted over the mapped products. */
  marginRatio: number | null;
  state: ValueState;
  /** Share of the entity's spend that sits on mapped products. Null when spend by ad is not available. */
  coveredSpendShare: number | null;
  /** True when contribution is zero or negative: no ROAS makes this pay. */
  neverBreaksEven: boolean;
  productsUsed: number;
  missing: BreakEvenMissing[];
  /** Plain sentence on how it was worked out. */
  basis: string;
}

export interface RollUpInput {
  /** The products this ad entity is mapped to (confident mappings only), with their contribution. */
  products: ProductContribution[];
  /** How many mapped products there are in all, including ones with no sales or no cost. */
  mappedProductCount: number;
  /** Spend on ads that have a confident mapping, and the entity's total spend. Null when spend by ad is not available. */
  spend: { covered: number; total: number } | null;
  variable: StoreVariableCosts;
}

const unknownBreakEven = (missing: BreakEvenMissing[], coveredSpendShare: number | null, basis: string, productsUsed = 0): BreakEven => ({
  roas: null,
  cpa: null,
  marginRatio: null,
  state: 'UNKNOWN',
  coveredSpendShare,
  neverBreaksEven: false,
  productsUsed,
  missing,
  basis,
});

/** Break-even for one campaign, ad group or ad from the products it is mapped to. */
export function rollUpBreakEven(input: RollUpInput): BreakEven {
  const missing: BreakEvenMissing[] = [...input.variable.missing];
  const covered = input.spend && input.spend.total > 0 ? round(Math.min(1, input.spend.covered / input.spend.total)) : null;

  if (input.mappedProductCount === 0) {
    return unknownBreakEven([{ code: 'NO_MAPPED_PRODUCTS', message: 'No product is linked to this ad, so its margin cannot be worked out. Confirm the product link.' }], covered, 'Break-even needs the products an ad sells.');
  }
  const usable = input.products.filter((p) => p.contributionRatio !== null && p.weight > 0);
  // Being recalculated is the store's state for a moment, not something to fill in: nothing else is said beside it.
  if (input.products.some((p) => p.unknownReason === 'RECALCULATING')) {
    return unknownBreakEven([{ code: 'RECALCULATING', message: 'Product revenue is being recalculated after a change in how sales are counted. Break-even comes back when it is done.' }], covered, 'Break-even waits for the recalculated product revenue.');
  }
  const unreadable = input.products.filter((p) => p.unknownReason === 'UNREADABLE_LINES').length;
  const taxNotRead = input.products.filter((p) => p.unknownReason === 'TAX_NOT_READ').length;
  const noCost = input.products.filter((p) => p.grossRatio === null && p.unknownReason === null && p.unknownLines > 0).length;
  const noSales = input.mappedProductCount - input.products.length;
  if (noSales > 0) missing.push({ code: 'NO_SALES', message: `${noSales} linked product${noSales === 1 ? ' has' : 's have'} no sales in the window.` });
  if (noCost > 0) missing.push({ code: 'PRODUCT_COST_MISSING', message: `Product cost is missing for ${noCost} linked product${noCost === 1 ? '' : 's'}.` });
  if (taxNotRead + unreadable > 0) {
    const lines: BreakEvenMissing[] = [];
    if (taxNotRead > 0) lines.push({ code: 'TAX_NOT_READ', message: `The tax in the prices of ${taxNotRead} linked product${taxNotRead === 1 ? '' : 's'} is not read from Shopify yet, so their sales without tax are not known.` });
    if (unreadable > 0) lines.push({ code: 'UNREADABLE_LINES', message: `The sales of ${unreadable} linked product${unreadable === 1 ? '' : 's'} cannot be read after discounts and refunds.` });
    // When that alone is the reason, asking for costs or links would not help.
    if (usable.length === 0 && noCost === 0 && noSales <= 0) return unknownBreakEven(lines, covered, 'No linked product has both revenue and cost known in the window.');
    missing.push(...lines);
  }
  if (usable.length === 0) {
    return unknownBreakEven(missing.length ? missing : [{ code: 'NO_SALES', message: 'The linked products have no sales in the window.' }], covered, 'No linked product has both revenue and cost known in the window.');
  }

  const weight = usable.reduce((sum, p) => sum + p.weight, 0);
  const marginRatio = round(usable.reduce((sum, p) => sum + (p.contributionRatio ?? 0) * p.weight, 0) / weight);
  let state = worst(...usable.map((p) => p.state), input.variable.state);
  if (usable.length < input.mappedProductCount) state = worst(state, 'PARTIAL');

  if (covered === null) {
    missing.push({ code: 'AD_SPEND_BY_AD_UNAVAILABLE', message: 'Spend by ad is not available for this entity, so the share of spend on linked products is unknown.' });
    state = worst(state, 'PARTIAL');
  } else if (covered < MIN_COVERED_SPEND_SHARE) {
    missing.push({ code: 'UNMAPPED_SPEND', message: `Only ${Math.round(covered * 100)}% of the spend is on ads linked to a product.` });
    return unknownBreakEven(missing, covered, 'Too little of the spend is linked to a product to work out a margin.', usable.length);
  } else if (covered < KNOWN_COVERED_SPEND_SHARE) {
    missing.push({ code: 'UNMAPPED_SPEND', message: `${Math.round((1 - covered) * 100)}% of the spend is on ads not linked to a product.` });
    state = worst(state, 'PARTIAL');
  }

  const returnLossRatio = round(usable.reduce((sum, p) => sum + p.returnLossRatio * p.weight, 0) / weight);
  const returns = input.variable.returnLossPerProduct ? ` and the return loss these products carry (${Math.round(returnLossRatio * 1000) / 10}% of revenue)` : '';
  const basis = `Revenue-weighted over ${usable.length} linked product${usable.length === 1 ? '' : 's'}: product margin minus the store's other variable costs (${Math.round((input.variable.ratio ?? 0) * 1000) / 10}% of revenue)${returns}.`;
  if (marginRatio <= MIN_USABLE_RATIO) {
    return {
      roas: null,
      cpa: null,
      marginRatio,
      state,
      coveredSpendShare: covered,
      neverBreaksEven: true,
      productsUsed: usable.length,
      missing: [...missing, { code: 'MARGIN_NOT_POSITIVE', message: 'After product cost, shipping, fees and returns these products leave no margin to pay for ads.' }],
      basis,
    };
  }
  const avg = input.variable.averageOrderRevenue;
  return {
    roas: round(1 / marginRatio, 2),
    cpa: avg === null ? null : round(avg * marginRatio, 2),
    marginRatio,
    state,
    coveredSpendShare: covered,
    neverBreaksEven: false,
    productsUsed: usable.length,
    missing,
    basis,
  };
}
