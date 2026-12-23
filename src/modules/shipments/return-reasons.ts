/**
 * Why parcels come back, who caused it, what it costs and where (AHM-311). Pure: shipments in, shares out. No buyer or driver data.
 *
 * Reasons come from the courier's own exception reason on the parcel's last failed attempt. The wording is mapped into a small set; text
 * that matches nothing is UNKNOWN, never dropped, so shares add up to 100%. The raw text is never returned (it can carry a note about
 * the buyer). Built against mocked Bosta wording until a real account confirms it (AHM-204).
 */
export const RETURN_REASONS = ['NOT_ANSWERING', 'REJECTED_AT_DOOR', 'WRONG_ADDRESS', 'CHANGED_MIND', 'STORE_ISSUE', 'COURIER_ISSUE', 'OTHER', 'UNKNOWN'] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];
export type ReturnSide = 'CUSTOMER' | 'STORE' | 'COURIER' | 'UNKNOWN';

const SIDE: Record<ReturnReason, ReturnSide> = {
  NOT_ANSWERING: 'CUSTOMER', REJECTED_AT_DOOR: 'CUSTOMER', WRONG_ADDRESS: 'CUSTOMER', CHANGED_MIND: 'CUSTOMER',
  STORE_ISSUE: 'STORE', COURIER_ISSUE: 'COURIER', OTHER: 'UNKNOWN', UNKNOWN: 'UNKNOWN',
};

// Ordered: the first match wins. "not answering" before "rejected" so "customer did not answer and rejected" is a no-answer.
const RULES: Array<[RegExp, ReturnReason]> = [
  [/(not\s*(answer|respond|reach)|no\s*answer|unreachable|didn'?t\s*(answer|pick)|phone\s*(off|closed|busy))/i, 'NOT_ANSWERING'],
  [/(wrong|incorrect|incomplete|invalid|missing|unclear).*(address|location|area)|address.*(wrong|incorrect|incomplete|invalid|not\s*found)/i, 'WRONG_ADDRESS'],
  [/(chang(e|ed)\s*(his|her|their)?\s*mind|no\s*longer\s*(want|need)|cancel(l)?ed\s*by\s*(the\s*)?(customer|consignee)|ordered\s*by\s*mistake)/i, 'CHANGED_MIND'],
  [/(reject|refus|declin|did\s*not\s*accept|not\s*accept)/i, 'REJECTED_AT_DOOR'],
  [/(wrong\s*(item|product|size|color)|damag|defect|broken|missing\s*item|not\s*as\s*described|expired)/i, 'STORE_ISSUE'],
  [/(lost|courier|driver|delay(ed)?|late|vehicle|hub|warehouse|rescheduled\s*by\s*(the\s*)?courier)/i, 'COURIER_ISSUE'],
];

export function normaliseReturnReason(text: string | null | undefined): ReturnReason {
  const value = (text ?? '').trim();
  if (!value) return 'UNKNOWN';
  for (const [pattern, reason] of RULES) if (pattern.test(value)) return reason;
  return 'OTHER';
}

/** Who caused it, from the courier's own wording. */
export const returnReasonSide = (text: string | null | undefined): ReturnSide => SIDE[normaliseReturnReason(text)];

export interface ReturnShipment {
  /** Store-local day the shipment closed, `YYYY-MM-DD`. */
  date: string;
  status: 'DELIVERED' | 'RETURNED';
  city: string | null;
  /** The district or zone inside the city, when the courier gives one. */
  district?: string | null;
  /** The courier's exception reason text from the last failed attempt, if any. Never returned. */
  reasonText: string | null;
  /** Fee for the send leg and for the bring-back leg. Null when the courier reported none. */
  sendFee: number | null;
  returnFee: number | null;
}

export const MIN_AREA_PARCELS = 10;
export const MAX_AREAS = 15;
const round = (value: number, places = 1) => Math.round(value * 10 ** places) / 10 ** places;
const pct = (part: number, whole: number) => (whole > 0 ? round((part / whole) * 100) : null);

function shares(returns: readonly ReturnShipment[]) {
  const counts = new Map<ReturnReason, number>(RETURN_REASONS.map((r) => [r, 0]));
  for (const r of returns) {
    const reason = normaliseReturnReason(r.reasonText);
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return RETURN_REASONS.map((reason) => ({ reason, count: counts.get(reason)!, sharePercent: pct(counts.get(reason)!, returns.length) }));
}

function bySide(reasons: ReturnType<typeof shares>, total: number) {
  const sides = new Map<ReturnSide, number>();
  for (const r of reasons) sides.set(SIDE[r.reason], (sides.get(SIDE[r.reason]) ?? 0) + r.count);
  return (['CUSTOMER', 'STORE', 'COURIER', 'UNKNOWN'] as const).map((side) => ({ side, count: sides.get(side) ?? 0, sharePercent: pct(sides.get(side) ?? 0, total) }));
}

function cost(returns: readonly ReturnShipment[]) {
  const full = returns.filter((r) => r.sendFee !== null && r.returnFee !== null);
  const total = full.reduce((s, r) => s + (r.sendFee ?? 0) + (r.returnFee ?? 0), 0);
  return {
    // The total is only an amount when every return has both fees; otherwise only the known part is given, apart.
    total: full.length === returns.length && returns.length > 0 ? round(total, 2) : null,
    knownTotal: round(total, 2),
    perReturn: full.length > 0 ? round(total / full.length, 2) : null,
    returnsWithBothFees: full.length,
    returns: returns.length,
  };
}

const cityOf = (c: ReturnShipment) => c.city;
/** A district is only named with its city: two cities can have a district of the same name. */
const districtOf = (c: ReturnShipment) => (c.city && c.district ? `${c.city}, ${c.district}` : null);

function areas(closed: readonly ReturnShipment[], previous: readonly ReturnShipment[], areaOf: (c: ReturnShipment) => string | null) {
  const storeRate = pct(closed.filter((c) => c.status === 'RETURNED').length, closed.length);
  const group = (list: readonly ReturnShipment[]) => {
    const m = new Map<string, ReturnShipment[]>();
    for (const c of list) {
      const area = areaOf(c);
      if (area) m.set(area, [...(m.get(area) ?? []), c]);
    }
    return m;
  };
  const now = group(closed);
  const before = group(previous);
  const rows = [...now.entries()]
    .filter(([, list]) => list.length >= MIN_AREA_PARCELS)
    .map(([city, list]) => {
      const returned = list.filter((c) => c.status === 'RETURNED').length;
      const prior = before.get(city) ?? [];
      return { area: city, parcels: list.length, returned, returnRate: pct(returned, list.length), previousReturnRate: prior.length >= MIN_AREA_PARCELS ? pct(prior.filter((c) => c.status === 'RETURNED').length, prior.length) : null, vsStore: storeRate !== null && list.length > 0 ? round((pct(returned, list.length) ?? 0) - storeRate) : null };
    })
    .sort((a, b) => (b.returnRate ?? 0) - (a.returnRate ?? 0) || b.returned - a.returned)
    .slice(0, MAX_AREAS);
  return { storeReturnRate: storeRate, minParcels: MIN_AREA_PARCELS, hiddenForTooFewParcels: [...now.values()].filter((l) => l.length < MIN_AREA_PARCELS).length, rows };
}

export function returnsBreakdown(current: readonly ReturnShipment[], previous: readonly ReturnShipment[]) {
  const returned = current.filter((c) => c.status === 'RETURNED');
  const prevReturned = previous.filter((c) => c.status === 'RETURNED');
  const reasons = shares(returned);
  const prevShares = new Map(shares(prevReturned).map((r) => [r.reason, r.sharePercent]));
  return {
    closedParcels: current.length,
    returned: returned.length,
    previousReturned: prevReturned.length,
    returnRate: pct(returned.length, current.length),
    previousReturnRate: previous.length > 0 ? pct(prevReturned.length, previous.length) : null,
    why: reasons.map((r) => ({ ...r, previousSharePercent: prevReturned.length > 0 ? (prevShares.get(r.reason) ?? null) : null })),
    who: bySide(reasons, returned.length),
    cost: cost(returned),
    areas: areas(current, previous, cityOf),
    districts: areas(current, previous, districtOf),
    drivers: { state: 'NOT_AVAILABLE' as const, reason: 'Bosta’s documentation names no driver on a delivery, so returns cannot be ranked by driver yet.' },
  };
}
