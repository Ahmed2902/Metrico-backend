/**
 * Inventory valuation and cost coverage (AHM-200). Pure functions, no database. Definitions are frozen in docs/INVENTORY_CONTRACT.md.
 *
 *   stock value   = available units x the unit cost the cost model gives today (COGS plus per-unit custom COGS items)
 *   coverage      = units whose cost is known / units in stock
 *   slow-moving   = stock with more than N days of cover, or no sales in the last 28 days
 *
 * A unit with an unknown cost is never valued at 0: the value is the known part, labelled partial, with the coverage next to it.
 */
import type { UnitCost } from '../costs/index.js';
import type { ForecastState } from './forecast.model.js';

export type ValueState = 'KNOWN' | 'PARTIAL' | 'UNKNOWN';
export type SlowMoving = 'SLOW' | 'NOT_SLOW' | 'UNCLASSIFIED';

export interface VariantFacts {
  variantId: string;
  productId: string;
  /** Null when Shopify gives no usable count (untracked, or no counted location). */
  stock: { available: number } | null;
  stockReason: string | null;
  cost: UnitCost;
  daysOfCover: number | null;
  forecastState: ForecastState;
}

export interface VariantValuation {
  /** Units in stock that count toward value: available, never below zero (an oversold variant holds nothing). */
  units: number;
  oversold: boolean;
  /** Null when the stock is Unknown, or the cost is, with units in stock. */
  value: { amount: number | null; state: 'KNOWN' | 'UNKNOWN'; reason: string | null };
  slowMoving: SlowMoving | null;
  slowReason: string | null;
}

const round2 = (v: number) => Math.round(v * 100) / 100;
const COST_REASONS: Record<string, string> = {
  NO_COST: 'No cost is set for this variant in Shopify or in Metrico.',
  CURRENCY_MISMATCH: 'The cost is in another currency than the store.',
  NO_VARIANT: 'The variant is not linked to a product.',
  NO_REVENUE: 'The cost depends on revenue and cannot be priced.',
  CUSTOM_COST_UNKNOWN: 'A custom cost charged per unit could not be priced.',
};

export function valueVariant(facts: VariantFacts, slowMovingDays: number): VariantValuation {
  if (!facts.stock) {
    return { units: 0, oversold: false, value: { amount: null, state: 'UNKNOWN', reason: facts.stockReason ?? 'Stock is not known for this variant.' }, slowMoving: null, slowReason: null };
  }
  const units = Math.max(0, facts.stock.available);
  const oversold = facts.stock.available < 0;
  let value: VariantValuation['value'];
  if (units === 0) value = { amount: 0, state: 'KNOWN', reason: null };
  else if (facts.cost.status === 'KNOWN' && facts.cost.unitCost !== null) value = { amount: round2(units * facts.cost.unitCost), state: 'KNOWN', reason: null };
  else value = { amount: null, state: 'UNKNOWN', reason: COST_REASONS[facts.cost.reason ?? 'NO_COST'] ?? 'The cost is not known.' };

  if (units === 0) return { units, oversold, value, slowMoving: null, slowReason: null };
  if (facts.forecastState === 'NO_DEMAND') return { units, oversold, value, slowMoving: 'SLOW', slowReason: 'No sales in the last 28 days.' };
  if (facts.forecastState === 'FORECAST' && facts.daysOfCover !== null) {
    return facts.daysOfCover > slowMovingDays
      ? { units, oversold, value, slowMoving: 'SLOW', slowReason: `${facts.daysOfCover} days of cover, more than ${slowMovingDays}.` }
      : { units, oversold, value, slowMoving: 'NOT_SLOW', slowReason: null };
  }
  return { units, oversold, value, slowMoving: 'UNCLASSIFIED', slowReason: 'Not enough sales history to say how fast it sells.' };
}

export interface Group {
  variants: number;
  /** Units in stock (stock known). */
  units: number;
  unitsKnownCost: number;
  unitsUnknownCost: number;
  /** Sum of the known values. With an unknown cost somewhere it is the known part only (state PARTIAL). */
  value: { amount: number | null; state: ValueState };
  /** Unit coverage: units with a known cost over units in stock. Null with no units. */
  coverage: number | null;
  variantsStockUnknown: number;
  oversoldVariants: number;
  /** Slow-moving stock whose cost is known (units, value), stock without enough history (unclassified), and how many variants are slow-moving whatever their cost. */
  slowMoving: { variants: number; units: number; value: number; unclassifiedUnits: number; unclassifiedValue: number };
}

export function emptyGroup(): Group {
  return {
    variants: 0, units: 0, unitsKnownCost: 0, unitsUnknownCost: 0, value: { amount: 0, state: 'KNOWN' }, coverage: null,
    variantsStockUnknown: 0, oversoldVariants: 0, slowMoving: { variants: 0, units: 0, value: 0, unclassifiedUnits: 0, unclassifiedValue: 0 },
  };
}

/** Adds one variant to a group's running totals. Call `finish` when every variant is in. */
export function addToGroup(group: Group, facts: VariantFacts, v: VariantValuation): void {
  group.variants += 1;
  if (!facts.stock) {
    group.variantsStockUnknown += 1;
    return;
  }
  if (v.oversold) group.oversoldVariants += 1;
  group.units += v.units;
  if (v.units === 0) return;
  const known = v.value.amount !== null;
  if (known) {
    group.unitsKnownCost += v.units;
    group.value.amount = (group.value.amount ?? 0) + v.value.amount!;
  } else group.unitsUnknownCost += v.units;
  if (v.slowMoving === 'SLOW') group.slowMoving.variants += 1;
  if (v.slowMoving === 'SLOW' && known) {
    group.slowMoving.units += v.units;
    group.slowMoving.value += v.value.amount!;
  } else if (v.slowMoving === 'UNCLASSIFIED' && known) {
    group.slowMoving.unclassifiedUnits += v.units;
    group.slowMoving.unclassifiedValue += v.value.amount!;
  }
}

export function finish(group: Group): Group {
  const { units, unitsKnownCost, unitsUnknownCost } = group;
  const state: ValueState = unitsUnknownCost === 0 ? 'KNOWN' : unitsKnownCost === 0 ? 'UNKNOWN' : 'PARTIAL';
  return {
    ...group,
    value: { amount: state === 'UNKNOWN' ? null : round2(group.value.amount ?? 0), state },
    coverage: units === 0 ? null : Math.round((unitsKnownCost / units) * 10_000) / 10_000,
    slowMoving: {
      variants: group.slowMoving.variants,
      units: group.slowMoving.units,
      value: round2(group.slowMoving.value),
      unclassifiedUnits: group.slowMoving.unclassifiedUnits,
      unclassifiedValue: round2(group.slowMoving.unclassifiedValue),
    },
  };
}
