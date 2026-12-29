/**
 * What a unit costs once a stock order has arrived (docs/COST_MODEL.md, IAS 2). Pure.
 *
 *  - The price on the order plus its share of the freight and customs, shared by the value of each line.
 *  - Averaged with the stock that was still there the evening before, at the cost that stock had. Without a known stock or a known
 *    cost for it there is nothing to average with, and the price of the order counts alone.
 *  - It counts for orders placed from the day the goods arrived. Until then, and for products without an order, the product cost does.
 */
import { resolveUnitCogs, type OverrideRow, type PurchaseCostRow, type ShopifyCostRow } from './cost-resolver.js';

export interface ReceivedPurchase {
  id: string;
  currencyCode: string;
  /** The start of the day the goods arrived, in the timezone of the store. */
  costsFrom: Date;
  recordedAt: Date;
  /** VAT inside the total. Null: not said. */
  vatAmount: number | null;
  freightAmount: number | null;
  customsAmount: number | null;
  lines: ReadonlyArray<{ id: string; variantId: string | null; productId: string | null; units: number; unitCost: number | null; stockBefore: number | null }>;
}

const UNIT = 1_000_000;
const round = (value: number) => Math.round(value * UNIT) / UNIT;

type Goods = { lines: ReadonlyArray<{ units: number; unitCost: number | null }>; freightAmount: number | null; customsAmount: number | null };

/**
 * One unit of each line with its share of freight and customs, in the order of the lines. Null: not known. With freight or customs a
 * single line without a price makes every line unknown, because nobody can say what its share is.
 */
export function landedUnitCosts(purchase: Goods): Array<number | null> {
  const extra = (purchase.freightAmount ?? 0) + (purchase.customsAmount ?? 0);
  if (extra === 0) return purchase.lines.map((l) => l.unitCost);
  if (purchase.lines.some((l) => l.unitCost === null)) return purchase.lines.map(() => null);
  const value = purchase.lines.reduce((sum, l) => sum + l.units * l.unitCost!, 0);
  const units = purchase.lines.reduce((sum, l) => sum + l.units, 0);
  // Goods that cost nothing still came with a freight bill: it is shared by the number of pieces.
  return purchase.lines.map((l) => round(value > 0 ? l.unitCost! * (1 + extra / value) : extra / units));
}

/** The part of the total that is not VAT. The invoice says it best; without it, the rate the merchant gave for product costs. */
function shareWithoutVat(purchase: ReceivedPurchase, vatPercent: number | null): number {
  if (purchase.vatAmount !== null && purchase.lines.every((l) => l.unitCost !== null)) {
    const total = purchase.lines.reduce((sum, l) => sum + l.units * l.unitCost!, 0) + (purchase.freightAmount ?? 0) + (purchase.customsAmount ?? 0);
    return total > 0 ? Math.max(0, total - purchase.vatAmount) / total : 1;
  }
  return vatPercent ? 100 / (100 + vatPercent) : 1;
}

export interface PurchaseCostInput {
  purchases: readonly ReceivedPurchase[];
  currency: string;
  /** VAT the business gets back is no cost, so it comes off the price. */
  withoutVat: boolean;
  vatPercent: number | null;
  /** The product costs, as they count: what the stock before the order cost. */
  overrides: OverrideRow[];
  shopifyCosts: ShopifyCostRow[];
}

/** The unit cost each received order starts, oldest first. An order in another currency than the store starts none. */
export function purchaseCostRows(input: PurchaseCostInput): PurchaseCostRow[] {
  const rows: PurchaseCostRow[] = [];
  const sameDay = new Map<string, number>();
  const ordered = input.purchases
    .filter((p) => p.currencyCode === input.currency)
    .sort((a, b) => a.costsFrom.getTime() - b.costsFrom.getTime() || a.recordedAt.getTime() - b.recordedAt.getTime() || a.id.localeCompare(b.id));
  for (const purchase of ordered) {
    const landed = landedUnitCosts(purchase);
    const share = input.withoutVat ? shareWithoutVat(purchase, input.vatPercent) : 1;
    // One product can be on two lines of an order, at two prices.
    const byVariant = new Map<string, { id: string; productId: string | null; units: number; value: number | null; before: number | null }>();
    purchase.lines.forEach((line, i) => {
      if (line.variantId === null) return;
      const cost = landed[i]!;
      const entry = byVariant.get(line.variantId) ?? { id: line.id, productId: line.productId, units: 0, value: 0, before: line.stockBefore };
      entry.units += line.units;
      entry.value = entry.value === null || cost === null ? null : entry.value + line.units * cost * share;
      byVariant.set(line.variantId, entry);
    });
    for (const [variantId, line] of byVariant) {
      const day = `${variantId}:${purchase.costsFrom.getTime()}`;
      const arrivedToday = sameDay.get(day) ?? 0;
      if (line.value === null) continue;
      const stock = line.before === null ? null : Math.max(0, line.before) + arrivedToday;
      const previous = resolveUnitCogs({ variantId, productId: line.productId }, { at: purchase.costsFrom, currency: input.currency, overrides: input.overrides, shopifyCosts: input.shopifyCosts, purchaseCosts: rows });
      const averaged = stock !== null && stock > 0 && previous.unitCost !== null;
      const amount = averaged ? (stock * previous.unitCost! + line.value) / (stock + line.units) : line.value / line.units;
      rows.push({ id: line.id, variantId, amount: round(amount), currency: input.currency, effectiveFrom: purchase.costsFrom, recordedAt: purchase.recordedAt });
      sameDay.set(day, arrivedToday + line.units);
    }
  }
  return rows;
}
