import type { Line, Statement, ValueState } from './money-statement.js';

/**
 * Business Overview extras (Analify parity). Pure: no database, no clock. Every figure is built from the Money statement that
 * the Money screen already shows, so the numbers agree. A missing input is Unknown (null), never 0.
 */
const round = (n: number, places = 2) => Math.round(n * 10 ** places) / 10 ** places;

export type BreakdownKind = 'add' | 'subtract' | 'memo' | 'total';
export interface BreakdownLine {
  key: string;
  label: string;
  kind: BreakdownKind;
  /** The amount as a positive number; `kind` says whether it is added, subtracted, shown for information, or the result. Null = Unknown. */
  amount: number | null;
  knownAmount: number;
  state: ValueState | 'NOT_AVAILABLE';
  note: string | null;
}

const fromLine = (key: string, label: string, kind: BreakdownKind, line: Line, note: string | null = null): BreakdownLine => ({ key, label, kind, amount: line.amount, knownAmount: line.knownAmount, state: line.state, note });

/** Courier-closed parcels that came back: the cash on delivery they would have brought in (RTO exposure). */
export interface RtoCash {
  connected: boolean;
  returnedParcels: number;
  /** Sum of the cash-on-delivery amounts of returned parcels; null when any returned parcel has no amount. */
  amount: number | null;
  knownAmount: number;
  withoutAmount: number;
}

export function rtoLine(rto: RtoCash): BreakdownLine {
  const note = 'Cash on delivery of parcels that came back. It is not a cost on its own: the real loss is in return loss and shipping above. Shown for information.';
  if (!rto.connected) return { key: 'rtoNotCollected', label: 'RTO orders not collected', kind: 'memo', amount: null, knownAmount: 0, state: 'NOT_AVAILABLE', note: 'Connect a courier to see this.' };
  const state: ValueState = rto.returnedParcels === 0 || rto.withoutAmount === 0 ? 'KNOWN' : rto.withoutAmount === rto.returnedParcels ? 'UNKNOWN' : 'PARTIAL';
  return { key: 'rtoNotCollected', label: 'RTO orders not collected', kind: 'memo', amount: state === 'KNOWN' ? rto.knownAmount : null, knownAmount: rto.knownAmount, state, note };
}

/** The profit lines in reading order. Net sales + shipping charged - costs = net profit, exactly as the Money statement adds up. */
export function profitBreakdown(statement: Statement, rto: RtoCash): BreakdownLine[] {
  return [
    fromLine('netRevenue', 'Net sales', 'add', statement.revenue.netRevenue),
    fromLine('shippingCharged', 'Shipping charged to customers', 'add', statement.revenue.shippingCharged),
    fromLine('cogs', 'Product costs', 'subtract', statement.costs.cogs),
    fromLine('shippingCost', 'Shipping costs', 'subtract', statement.costs.shippingCost),
    fromLine('paymentFees', 'Payment and COD fees', 'subtract', statement.costs.paymentFees),
    fromLine('returnLoss', 'Return loss', 'subtract', statement.costs.returnLoss),
    fromLine('otherCosts', 'Other costs', 'subtract', statement.costs.otherCosts),
    fromLine('adSpend', 'Ad spend', 'subtract', statement.adSpend, 'Ad spend is read live from the platforms, so today moves while campaigns run.'),
    ...(statement.adVat ? [fromLine('adVat', 'VAT on ad bills', 'subtract' as const, statement.adVat, 'You said you do not get VAT back, so it is a cost.')] : []),
    fromLine('fixedCosts', 'Fixed costs', 'subtract', statement.fixedCosts),
    fromLine('oneOffExpenses', 'One-off expenses', 'subtract', statement.oneOffExpenses),
    fromLine('netProfit', 'Net profit', 'total', statement.netProfit),
    fromLine('refunds', 'Returns (your store’s refunds)', 'memo', statement.revenue.refunds, 'Already inside net sales; not subtracted again.'),
    rtoLine(rto),
  ];
}

export interface MarginWarning {
  threshold: number;
  thresholdSource: 'BRAIN' | 'DEFAULT';
  actual: number;
  message: string;
}

export const DEFAULT_MARGIN_THRESHOLD_PERCENT = 20;

/** A warning only when the net margin is known and below the merchant's target (or the default). Null otherwise: never a guess. */
export function marginWarning(statement: Statement, targetMarginPercent: number | null): MarginWarning | null {
  const revenue = statement.revenue.netRevenue.state === 'KNOWN' ? statement.revenue.netRevenue.knownAmount : null;
  const profit = statement.netProfit.state === 'KNOWN' ? statement.netProfit.knownAmount : null;
  if (revenue === null || profit === null || revenue <= 0) return null;
  const actual = round((profit / revenue) * 100, 1);
  const threshold = targetMarginPercent ?? DEFAULT_MARGIN_THRESHOLD_PERCENT;
  if (actual >= threshold) return null;
  return {
    threshold,
    thresholdSource: targetMarginPercent === null ? 'DEFAULT' : 'BRAIN',
    actual,
    message: `You're keeping ${actual}% of sales after ads, shipping and product costs, below your ${threshold}% ${targetMarginPercent === null ? 'default ' : ''}target. Raise the basket or bring costs down.`,
  };
}

export interface RoasDay {
  date: string;
  value: number | null;
}

/** Revenue per ad dollar by day, on orders as placed. Null on days with no ad spend or an unknown input. */
export function roasSeries(days: Array<{ from: string; statement: Statement }>): RoasDay[] {
  return days.map((d) => {
    const spend = d.statement.adSpend.amount;
    const revenue = d.statement.revenue.netRevenue.amount;
    return { date: d.from, value: spend !== null && spend > 0 && revenue !== null ? round(revenue / spend, 2) : null };
  });
}

/** Cumulative net sales by day for the month so far; stops at the first unknown day (never fills it). */
export function cumulative(days: Array<{ from: string; statement: Statement }>): Array<{ date: string; netRevenue: number | null }> {
  let total = 0;
  let broken = false;
  return days.map((d) => {
    const amount = d.statement.revenue.netRevenue.amount;
    if (amount === null) broken = true;
    if (broken) return { date: d.from, netRevenue: null };
    total = round(total + (amount as number));
    return { date: d.from, netRevenue: total };
  });
}

export interface ProviderClaim {
  provider: string;
  currency: string | null;
  claimedValue: number | null;
}

/** Store sales on the basis the platforms report on: with the VAT inside prices. Unknown when the sales or their VAT are. */
export function salesWithVat(statement: Statement): number | null {
  const { netRevenue, taxInPrices } = statement.revenue;
  if (!taxInPrices) return netRevenue.amount;
  return netRevenue.amount === null || taxInPrices.amount === null ? null : round(netRevenue.amount + taxInPrices.amount);
}

/**
 * What the ad platforms claim against what the store sold. Claims overlap (a sale can be claimed by Meta and Google), so
 * they are shown per platform and as a share of store sales, not as extra revenue. Only platforms reporting in the store
 * currency count; the rest are listed as unavailable, never converted.
 */
export function platformClaim(input: { storeCurrency: string; storeSales: number | null; providers: ProviderClaim[]; vatAddedBack?: boolean }) {
  const usable = input.providers.filter((p) => p.currency === input.storeCurrency && p.claimedValue !== null);
  const unavailable = input.providers.filter((p) => !(p.currency === input.storeCurrency && p.claimedValue !== null)).map((p) => p.provider);
  const claimed = usable.length > 0 ? round(usable.reduce((s, p) => s + (p.claimedValue ?? 0), 0)) : null;
  const percentOfStoreSales = claimed !== null && input.storeSales !== null && input.storeSales > 0 ? round((claimed / input.storeSales) * 100, 1) : null;
  return {
    storeSales: input.storeSales,
    claimed,
    percentOfStoreSales,
    overClaim: percentOfStoreSales !== null && percentOfStoreSales > 100,
    byPlatform: usable.map((p) => ({ provider: p.provider, claimedValue: p.claimedValue })),
    unavailable,
    note: 'Platforms each claim a sale in their own attribution window, so claims overlap and can add up to more than the store sold.' + (input.vatAddedBack ? ' Platforms count VAT, so the VAT in your prices is added back to store sales here.' : ''),
  };
}
