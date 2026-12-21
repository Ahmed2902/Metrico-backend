/**
 * Business alerts: what a merchant should be told about without opening Metrico. Pure rules over numbers Metrico already
 * computed (the overview with its comparison period, the product list with its advice). An unknown number never triggers
 * an alert and is never read as 0.
 */
export type BusinessCondition = 'OUT_OF_STOCK' | 'LOW_STOCK' | 'SPEND_NO_SALES' | 'SALES_DROP' | 'ROAS_BELOW_TARGET';

export const BUSINESS_ALERT_THRESHOLDS = {
  /** Ad spend, in the store currency, under which "spend with no sales" is not worth an email. */
  minSpendNoSales: 20,
  /** A drop is only reported when the period before had at least this many orders; below it, week to week noise is normal. */
  minPreviousOrders: 5,
  dropPercent: 40,
  roasBelowTargetShare: 0.8,
  minSpendForRoas: 50,
  maxProductsListed: 5,
} as const;

export interface BusinessAlertInput {
  currency: string | null;
  orders: { value: number | null; previous: number | null; changePct: number | null };
  adSpend: { value: number | null };
  blendedRoas: { value: number | null };
  targetRoas: number | null;
  products: Array<{ title: string | null; advice: string | null }>;
}

export interface BusinessAlert {
  condition: BusinessCondition;
  headline: string;
  detail: string;
  items: string[];
}

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const names = (rows: BusinessAlertInput['products'], advice: string) => rows.filter((p) => p.advice === advice).map((p) => p.title ?? 'Unnamed product');

export function evaluateBusinessAlerts(input: BusinessAlertInput): BusinessAlert[] {
  const t = BUSINESS_ALERT_THRESHOLDS;
  const out: BusinessAlert[] = [];

  const out0 = names(input.products, 'RESTOCK');
  if (out0.length > 0) {
    out.push({
      condition: 'OUT_OF_STOCK',
      headline: out0.length === 1 ? '1 product that was selling is out of stock' : `${out0.length} products that were selling are out of stock`,
      detail: 'Sales and ad traffic to them are lost until they are back.',
      items: out0.slice(0, t.maxProductsListed),
    });
  }
  const low = names(input.products, 'RESTOCK_SOON');
  if (low.length > 0) {
    out.push({
      condition: 'LOW_STOCK',
      headline: low.length === 1 ? '1 product will run out soon' : `${low.length} products will run out soon`,
      detail: 'At the current pace their stock does not last. Order more before they sell out.',
      items: low.slice(0, t.maxProductsListed),
    });
  }

  const spend = num(input.adSpend.value);
  const orders = num(input.orders.value);
  if (spend !== null && spend >= t.minSpendNoSales && orders === 0) {
    out.push({
      condition: 'SPEND_NO_SALES',
      headline: 'Ads are spending and the store had no orders',
      detail: `${Math.round(spend)} ${input.currency ?? ''} of ad spend in the last 7 days with no orders in Shopify. Check the ads and the checkout.`.replace('  ', ' '),
      items: [],
    });
  }

  const previous = num(input.orders.previous);
  const change = num(input.orders.changePct);
  if (previous !== null && previous >= t.minPreviousOrders && change !== null && change <= -t.dropPercent) {
    out.push({
      condition: 'SALES_DROP',
      headline: `Orders fell ${Math.round(Math.abs(change))}% against the week before`,
      detail: `${orders ?? 'Unknown'} orders in the last 7 days, ${previous} the week before.`,
      items: [],
    });
  }

  const roas = num(input.blendedRoas.value);
  if (roas !== null && input.targetRoas !== null && spend !== null && spend >= t.minSpendForRoas && roas < input.targetRoas * t.roasBelowTargetShare) {
    out.push({
      condition: 'ROAS_BELOW_TARGET',
      headline: 'Return on ad spend is well under your target',
      detail: `${Math.round(roas * 100) / 100}× against a target of ${input.targetRoas}×, on ${Math.round(spend)} ${input.currency ?? ''} of spend.`.replace('  ', ' '),
      items: [],
    });
  }
  return out;
}
