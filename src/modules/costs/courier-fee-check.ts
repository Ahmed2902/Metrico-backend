/**
 * Courier fee check (AHM-275). Pure: shipments and rate cards in, overcharge flags out.
 *
 * It compares what the courier charged with what the merchant said to expect, and flags only a charge ABOVE the
 * expected fee. A fee the courier did not report, a rate the merchant did not enter and a currency that does not match
 * are never compared and never turned into 0: they are counted as "not checked". Four flags:
 *  - DELIVERY_FEE_ABOVE_RATE: the delivery fee is above the region's rate (often a higher zone tier).
 *  - COD_FEE_ABOVE_RATE: the cash-on-delivery fee is above the flat or percentage rate.
 *  - RETURN_FEE_ABOVE_RATE: a return leg's fee is above the return rate.
 *  - DUPLICATE_RETURN_CHARGE: an order has more than one live return leg with a fee; every leg after the first is flagged
 *    for its whole fee.
 * A charge within the tolerance of the expected fee is rounding, not an overcharge.
 */
import { cardHasRates, expectedCodFee, rateCardAt, ratesFor, type RateCardRow } from './courier-rate-card.js';

/** A charge is flagged only when it exceeds the expected fee by more than the larger of these. */
export const FEE_TOLERANCE = { absolute: 0.5, relative: 0.02 } as const;
export const feeTolerance = (expected: number) => Math.max(FEE_TOLERANCE.absolute, expected * FEE_TOLERANCE.relative);

export type FeeFlagType = 'DELIVERY_FEE_ABOVE_RATE' | 'COD_FEE_ABOVE_RATE' | 'RETURN_FEE_ABOVE_RATE' | 'DUPLICATE_RETURN_CHARGE';

export interface FeeShipment {
  id: string;
  trackingNumber: string | null;
  kind: string;
  status: string;
  createdAt: Date;
  shippingFee: number | null;
  codFee: number | null;
  codAmount: number | null;
  currencyCode: string | null;
  orderId: string | null;
  orderName: string | null;
  regionKey: string | null;
  regionName: string | null;
}

export interface FeeFlag {
  id: string;
  type: FeeFlagType;
  shipmentId: string;
  trackingNumber: string | null;
  orderId: string | null;
  orderName: string | null;
  regionKey: string | null;
  regionName: string | null;
  currencyCode: string;
  /** What the rate card says to expect. For a duplicate return charge it is 0: a second return charge is not expected. */
  expected: number;
  charged: number;
  difference: number;
  at: Date;
  message: string;
}

export interface FeeCheckCoverage {
  /** Shipments with at least one fee that was compared with a rate. */
  checked: number;
  notChecked: { noRateCard: number; currencyUnknown: number; currencyMismatch: number };
}

const DELIVERY_KINDS = new Set(['FORWARD', 'EXCHANGE']);
const RETURN_KINDS = new Set(['RETURN_TO_SENDER', 'CUSTOMER_RETURN']);
/** A parcel is billed once it has a final outcome. A parcel still on its way may carry an estimate, so it is not compared. */
const BILLED = new Set(['DELIVERED', 'DELIVERY_FAILED', 'RETURNED']);
const money = (value: number) => Math.round(value * 100) / 100;
const where = (s: FeeShipment) => (s.regionName ? ` to ${s.regionName}` : '');
const ref = (s: FeeShipment) => (s.trackingNumber ? `parcel ${s.trackingNumber}` : 'a parcel');

function flag(s: FeeShipment, type: FeeFlagType, currencyCode: string, expected: number, charged: number, message: string): FeeFlag {
  return {
    id: `${type}:${s.id}`,
    type,
    shipmentId: s.id,
    trackingNumber: s.trackingNumber,
    orderId: s.orderId,
    orderName: s.orderName,
    regionKey: s.regionKey,
    regionName: s.regionName,
    currencyCode,
    expected: money(expected),
    charged: money(charged),
    difference: money(charged - expected),
    at: s.createdAt,
    message,
  };
}

/** Compared in hundredths, so a binary rounding error such as 61.2 - 60 = 1.2000000000000028 is not an overcharge. */
const above = (charged: number, expected: number) => Math.round((charged - expected) * 100) > Math.round(feeTolerance(expected) * 100);

export function checkCourierFees(shipments: FeeShipment[], cards: RateCardRow[]): { flags: FeeFlag[]; coverage: FeeCheckCoverage } {
  const flags: FeeFlag[] = [];
  const coverage: FeeCheckCoverage = { checked: 0, notChecked: { noRateCard: 0, currencyUnknown: 0, currencyMismatch: 0 } };
  const usable = cards.filter(cardHasRates);

  /** The card for this parcel, or null after counting why it cannot be checked. */
  const cardFor = (s: FeeShipment): RateCardRow | null => {
    const card = rateCardAt(usable, s.createdAt);
    if (!card) {
      coverage.notChecked.noRateCard += 1;
      return null;
    }
    if (s.currencyCode === null) {
      coverage.notChecked.currencyUnknown += 1;
      return null;
    }
    if (s.currencyCode !== card.currencyCode) {
      coverage.notChecked.currencyMismatch += 1;
      return null;
    }
    return card;
  };

  for (const s of shipments) {
    if (!BILLED.has(s.status)) continue;
    const isDelivery = DELIVERY_KINDS.has(s.kind);
    const isReturn = RETURN_KINDS.has(s.kind);
    if (!isDelivery && !isReturn) continue;
    const hasFee = isDelivery ? s.shippingFee !== null || s.codFee !== null : s.shippingFee !== null;
    if (!hasFee) continue;
    const card = cardFor(s);
    if (!card) continue;
    const rates = ratesFor(card, s.regionKey);
    let compared = false;

    if (isDelivery && s.shippingFee !== null && rates.deliveryFee !== null) {
      compared = true;
      if (above(s.shippingFee, rates.deliveryFee))
        flags.push(flag(s, 'DELIVERY_FEE_ABOVE_RATE', card.currencyCode, rates.deliveryFee, s.shippingFee,
          `The courier charged ${money(s.shippingFee)} ${card.currencyCode} for ${ref(s)}${where(s)}, against an expected ${money(rates.deliveryFee)}. A higher zone tier is a common cause.`));
    }
    if (isDelivery && s.codFee !== null) {
      const expected = expectedCodFee(rates, s.codAmount);
      if (expected !== null) {
        compared = true;
        if (above(s.codFee, expected))
          flags.push(flag(s, 'COD_FEE_ABOVE_RATE', card.currencyCode, expected, s.codFee,
            `The courier charged a ${money(s.codFee)} ${card.currencyCode} cash-on-delivery fee on ${ref(s)}, against an expected ${money(expected)}.`));
      }
    }
    if (isReturn && s.shippingFee !== null && rates.returnFee !== null) {
      compared = true;
      if (above(s.shippingFee, rates.returnFee))
        flags.push(flag(s, 'RETURN_FEE_ABOVE_RATE', card.currencyCode, rates.returnFee, s.shippingFee,
          `The courier charged ${money(s.shippingFee)} ${card.currencyCode} to bring ${ref(s)} back${where(s)}, against an expected ${money(rates.returnFee)}.`));
    }
    if (compared) coverage.checked += 1;
  }

  // More than one live return leg with a fee on the same order: every leg after the first is a second charge.
  const legsByOrder = new Map<string, FeeShipment[]>();
  for (const s of shipments) {
    if (!RETURN_KINDS.has(s.kind) || s.status === 'CANCELLED' || s.orderId === null || s.shippingFee === null || s.shippingFee <= 0) continue;
    const list = legsByOrder.get(s.orderId) ?? [];
    list.push(s);
    legsByOrder.set(s.orderId, list);
  }
  for (const legs of legsByOrder.values()) {
    if (legs.length < 2) continue;
    legs.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    for (const extra of legs.slice(1)) {
      const card = rateCardAt(usable, extra.createdAt);
      if (!card || extra.currencyCode === null || extra.currencyCode !== card.currencyCode) continue;
      flags.push(flag(extra, 'DUPLICATE_RETURN_CHARGE', card.currencyCode, 0, extra.shippingFee!,
        `${extra.orderName ? `Order ${extra.orderName}` : 'This order'} has ${legs.length} return charges. ${ref(extra)} was billed ${money(extra.shippingFee!)} ${card.currencyCode} after the first.`));
    }
  }

  flags.sort((a, b) => b.at.getTime() - a.at.getTime() || a.id.localeCompare(b.id));
  return { flags, coverage };
}

/** What the flags add up to, per currency and per type. */
export function summariseFeeFlags(flags: FeeFlag[]) {
  const byCurrency = new Map<string, { currencyCode: string; flags: number; overcharged: number }>();
  const byType: Record<FeeFlagType, number> = { DELIVERY_FEE_ABOVE_RATE: 0, COD_FEE_ABOVE_RATE: 0, RETURN_FEE_ABOVE_RATE: 0, DUPLICATE_RETURN_CHARGE: 0 };
  for (const f of flags) {
    byType[f.type] += 1;
    const row = byCurrency.get(f.currencyCode) ?? { currencyCode: f.currencyCode, flags: 0, overcharged: 0 };
    row.flags += 1;
    row.overcharged += f.difference;
    byCurrency.set(f.currencyCode, row);
  }
  return {
    flags: flags.length,
    byType,
    byCurrency: [...byCurrency.values()].map((r) => ({ ...r, overcharged: money(r.overcharged) })).sort((a, b) => a.currencyCode.localeCompare(b.currencyCode)),
  };
}
