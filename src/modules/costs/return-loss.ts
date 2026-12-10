/**
 * Return-loss costs (AHM-183, REV-19, REV-20, REV-21). Pure: no database, no clock.
 *
 * - The product's own cost is never part of return loss. A recoverable, restocked product is not a loss (its COGS is
 *   reversed); a lost product stays in COGS exactly once (REV-19, REV-20).
 * - Return loss is the merchant-borne extra: outbound shipping retained by the courier, return shipping, handling,
 *   restocking, inspection and configured packaging. Each entry needs evidence (a Bosta charge, or a merchant-entered
 *   record with a reference); without it the component is Unknown and the total is Incomplete, never zero (REV-21).
 * - A cost is recognised on the day it is confirmed, not when it was incurred. Until then it is pending.
 * - A replayed event (same event id) counts once. A reversal or correction is another entry and the amounts add up, so
 *   the whole history stays visible.
 * - Amounts keep their currency: this module never converts. A foreign-currency entry is reported by currency and the
 *   single total is withheld.
 * - Return loss never changes the original sale, refund metrics or revenue reversal metrics.
 */

export type ReturnCondition = 'RECOVERABLE' | 'LOST' | 'UNINSPECTED';
export const RETURN_LOSS_COMPONENTS = ['OUTBOUND_SHIPPING_RETAINED', 'RETURN_SHIPPING', 'HANDLING', 'RESTOCKING', 'INSPECTION', 'PACKAGING'] as const;
export type ReturnLossComponent = (typeof RETURN_LOSS_COMPONENTS)[number];

export interface ReturnLossEntry {
  component: string;
  /** Signed: a reversal is negative. Null when the amount is not known. */
  amount: number | null;
  currency: string;
  source?: 'MERCHANT_ENTERED' | 'BOSTA_CHARGE';
  evidenced: boolean;
  confirmed: boolean;
  incurredAt?: string;
  confirmedAt?: string;
  eventId?: string;
  reverses?: string;
  corrects?: string;
  /** The shipment (or other record) the charge belongs to. A partial return attaches to its shipment, not a product. */
  attachedTo?: string;
  /** Per order line, only when the source itself gives the split. Never inferred. */
  allocation?: Record<string, number>;
}

export interface ReturnLossInput {
  unitCost: number | null;
  quantity: number;
  currency: string;
  condition: ReturnCondition;
  /** Shopify confirmed the returned units back in stock. */
  restocked?: boolean;
  /** The merchant's configured packaging cost; `null` means they never configured one (no component, not Unknown). */
  packagingConfigured?: number | null;
  costs: ReturnLossEntry[];
}

export type ProductCostTreatment = 'NOT_A_LOSS' | 'AWAITING_RESTOCK' | 'CANONICAL_COGS' | 'UNKNOWN';
export type ReturnLossStatus = 'KNOWN' | 'INCOMPLETE' | 'PENDING_CONFIRMATION' | 'NONE_RECORDED' | 'UNKNOWN';

export interface ReturnLossResult {
  productCostTreatment: ProductCostTreatment;
  /** What stays in COGS for the returned units. Null when the cost or the condition is unknown. */
  productCostInCogs: number | null;
  /** Always 0: the product's cost is never counted in return loss as well (counted once). */
  productCostInReturnLoss: 0;
  productCostCountedTimes: 1 | 0;
  returnLoss: {
    status: ReturnLossStatus;
    /** Recognised total in the order currency. Null when Unknown, Incomplete or a foreign currency is involved. */
    total: number | null;
    knownSubtotal: number;
    recognisedTotal: number;
    pendingTotal: number;
    components: Record<string, number>;
    unknownComponents: string[];
    totalsByCurrency: Record<string, number>;
    converted: false;
    recognisedOn: string | null;
  };
  omittedComponents: string[];
  duplicatesIgnored: number;
  provenanceEntries: number;
  attachedTo: string | null;
  productLineAllocation: Record<string, number> | null;
  warnings: string[];
  originalSaleChanged: false;
  refundMetricsChanged: false;
  revenueReversalMetricsChanged: false;
  rules: string[];
}

const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

export function resolveReturnLoss(input: ReturnLossInput): ReturnLossResult {
  const warnings: string[] = [];

  // Replays: an event id seen before is ignored.
  const seen = new Set<string>();
  const entries: ReturnLossEntry[] = [];
  let duplicatesIgnored = 0;
  for (const entry of input.costs) {
    if (entry.eventId) {
      if (seen.has(entry.eventId)) {
        duplicatesIgnored += 1;
        continue;
      }
      seen.add(entry.eventId);
    }
    entries.push(entry);
  }

  // The product's own cost.
  const productCost = input.unitCost === null ? null : round(input.unitCost * input.quantity);
  let productCostTreatment: ProductCostTreatment;
  let productCostInCogs: number | null;
  if (input.condition === 'UNINSPECTED') {
    productCostTreatment = 'UNKNOWN';
    productCostInCogs = null;
  } else if (input.condition === 'RECOVERABLE' && input.restocked) {
    productCostTreatment = 'NOT_A_LOSS';
    productCostInCogs = 0;
  } else if (input.condition === 'RECOVERABLE') {
    // REV-14: COGS reverses only when Shopify confirms the restock.
    productCostTreatment = 'AWAITING_RESTOCK';
    productCostInCogs = productCost;
  } else {
    productCostTreatment = 'CANONICAL_COGS';
    productCostInCogs = productCost;
  }

  // Components.
  const components: Record<string, number> = {};
  const totalsByCurrency: Record<string, number> = {};
  const unknown = new Set<string>();
  let pendingTotal = 0;
  let recognisedOn: string | null = null;
  let foreign = false;
  for (const entry of entries) {
    if (entry.amount === null || !entry.evidenced) {
      unknown.add(entry.component);
      continue;
    }
    if (!entry.confirmed) {
      if (entry.currency === input.currency) pendingTotal += entry.amount;
      else foreign = true;
      continue;
    }
    totalsByCurrency[entry.currency] = round((totalsByCurrency[entry.currency] ?? 0) + entry.amount);
    if (entry.currency === input.currency) components[entry.component] = round((components[entry.component] ?? 0) + entry.amount);
    else foreign = true;
    if (entry.confirmedAt && (recognisedOn === null || entry.confirmedAt > recognisedOn)) recognisedOn = entry.confirmedAt;
  }
  const recognisedTotal = round(Object.values(components).reduce((s, v) => s + v, 0));

  let status: ReturnLossStatus;
  if (unknown.size > 0) status = 'INCOMPLETE';
  else if (pendingTotal > 0) status = 'PENDING_CONFIRMATION';
  else if (entries.length === 0) status = input.condition === 'UNINSPECTED' ? 'UNKNOWN' : 'NONE_RECORDED';
  else status = 'KNOWN';
  const total = status === 'KNOWN' || status === 'NONE_RECORDED' ? (foreign ? null : recognisedTotal) : status === 'PENDING_CONFIRMATION' ? recognisedTotal : null;

  // Attachment and explicit allocation.
  const attached = [...new Set(entries.map((e) => e.attachedTo).filter((v): v is string => !!v))];
  let productLineAllocation: Record<string, number> | null = null;
  for (const entry of entries) {
    if (!entry.allocation || entry.amount === null) continue;
    const split = Object.values(entry.allocation).reduce((s, v) => s + v, 0);
    if (Math.abs(split - entry.amount) > 0.000001) {
      warnings.push(`ALLOCATION_MISMATCH:${entry.component}`);
      continue;
    }
    productLineAllocation ??= {};
    for (const [line, amount] of Object.entries(entry.allocation)) productLineAllocation[line] = round((productLineAllocation[line] ?? 0) + amount);
  }

  return {
    productCostTreatment,
    productCostInCogs,
    productCostInReturnLoss: 0,
    productCostCountedTimes: productCostTreatment === 'NOT_A_LOSS' || productCostTreatment === 'UNKNOWN' ? 0 : 1,
    returnLoss: {
      status,
      total,
      knownSubtotal: recognisedTotal,
      recognisedTotal,
      pendingTotal: round(pendingTotal),
      components,
      unknownComponents: [...unknown],
      totalsByCurrency,
      converted: false,
      recognisedOn,
    },
    omittedComponents: input.packagingConfigured === null ? ['PACKAGING'] : [],
    duplicatesIgnored,
    provenanceEntries: entries.length,
    attachedTo: attached.length === 1 ? attached[0]! : null,
    productLineAllocation,
    warnings,
    originalSaleChanged: false,
    refundMetricsChanged: false,
    revenueReversalMetricsChanged: false,
    rules: ['REV-19', 'REV-20', 'REV-21'],
  };
}
