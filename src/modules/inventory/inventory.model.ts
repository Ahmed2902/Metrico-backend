/**
 * Inventory contract (AHM-196). Pure functions, no database. See docs/INVENTORY_CONTRACT.md.
 *
 * One truth per variant: what is on hand, available, committed and incoming across the locations that count toward
 * what the store can sell. Stock the platform does not track is Unknown (null), never 0.
 */

export const INVENTORY_CONTRACT_VERSION = '1';

export interface LocationFacts {
  id: string;
  name: string;
  isActive: boolean;
  deletedAt: Date | null;
  fulfillsOnlineOrders: boolean | null;
  /** The merchant's override. Null follows Shopify. */
  countsTowardStock: boolean | null;
}

export type LocationRuleSource = 'MERCHANT' | 'SHOPIFY' | 'ONLY_LOCATION' | 'UNDECIDED' | 'INACTIVE';

export interface LocationRule {
  locationId: string;
  name: string;
  counts: boolean;
  source: LocationRuleSource;
  /** True when Shopify gave no answer and the merchant has not chosen, with more than one location to choose between. */
  needsReview: boolean;
  reason: string;
}

/**
 * Which locations count toward stock. Order of precedence: a location that is inactive or deleted never counts; the
 * merchant's choice; what Shopify says (fulfils online orders); the only active location when Shopify says nothing.
 * With several active locations and no answer from anyone, the location does not count and is flagged for review
 * rather than guessed.
 */
export function resolveLocationRules(locations: readonly LocationFacts[]): LocationRule[] {
  const active = locations.filter((l) => l.isActive && !l.deletedAt);
  const soleActive = active.length === 1 ? active[0]!.id : null;
  return locations.map((l): LocationRule => {
    const base = { locationId: l.id, name: l.name };
    if (!l.isActive || l.deletedAt) return { ...base, counts: false, source: 'INACTIVE', needsReview: false, reason: 'The location is inactive or deleted in Shopify.' };
    if (l.countsTowardStock !== null) {
      return { ...base, counts: l.countsTowardStock, source: 'MERCHANT', needsReview: false, reason: l.countsTowardStock ? 'You chose to count this location.' : 'You chose not to count this location.' };
    }
    if (l.fulfillsOnlineOrders !== null) {
      return { ...base, counts: l.fulfillsOnlineOrders, source: 'SHOPIFY', needsReview: false, reason: l.fulfillsOnlineOrders ? 'Shopify says this location fulfils online orders.' : 'Shopify says this location does not fulfil online orders.' };
    }
    if (soleActive === l.id) return { ...base, counts: true, source: 'ONLY_LOCATION', needsReview: false, reason: 'It is the only active location.' };
    return { ...base, counts: false, source: 'UNDECIDED', needsReview: true, reason: 'Shopify does not say whether this location fulfils online orders and you have not chosen. It is not counted until you do.' };
  });
}

export interface LevelFacts {
  locationId: string;
  available: number;
  onHand: number;
  committed: number;
  incoming: number;
  updatedAt: Date;
}

export type StockState = 'KNOWN' | 'UNTRACKED' | 'NO_COUNTED_LOCATION';

export interface StockQuantities {
  onHand: number;
  available: number;
  committed: number;
  incoming: number;
}

export interface VariantStock {
  state: StockState;
  /** Why the quantities are Unknown. Null when they are known. */
  reason: string | null;
  /** Counted locations only. Null (Unknown) unless the state is KNOWN. */
  counted: StockQuantities | null;
  /** Units at locations that are not counted, so a merchant sees where the rest of the stock is. Null when none is held there. */
  excluded: StockQuantities | null;
  /** Available is below zero: more was sold than Shopify has. */
  oversold: boolean;
  locationsCounted: number;
  lastUpdatedAt: string | null;
}

const zero = (): StockQuantities => ({ onHand: 0, available: 0, committed: 0, incoming: 0 });
const addInto = (target: StockQuantities, level: LevelFacts) => {
  target.onHand += level.onHand;
  target.available += level.available;
  target.committed += level.committed;
  target.incoming += level.incoming;
};

/** Aggregates one variant's levels over the counted locations. Untracked inventory is Unknown, not zero. */
export function aggregateVariantStock(input: { tracked: boolean; levels: readonly LevelFacts[]; rules: readonly LocationRule[] }): VariantStock {
  const counts = new Map(input.rules.map((r) => [r.locationId, r.counts]));
  const counted = zero();
  const excluded = zero();
  let countedLevels = 0;
  let excludedLevels = 0;
  let latest: Date | null = null;
  for (const level of input.levels) {
    if (counts.get(level.locationId) === true) {
      addInto(counted, level);
      countedLevels += 1;
      if (!latest || level.updatedAt > latest) latest = level.updatedAt;
    } else {
      addInto(excluded, level);
      excludedLevels += 1;
    }
  }
  const excludedOut = excludedLevels > 0 ? excluded : null;
  if (!input.tracked) {
    return { state: 'UNTRACKED', reason: 'Shopify does not track inventory for this variant, so there is no stock count.', counted: null, excluded: null, oversold: false, locationsCounted: 0, lastUpdatedAt: null };
  }
  if (countedLevels === 0) {
    return {
      state: 'NO_COUNTED_LOCATION',
      reason: excludedLevels > 0 ? 'Its stock is only at locations that are not counted.' : 'No stock level has been synced for this variant at any location.',
      counted: null,
      excluded: excludedOut,
      oversold: false,
      locationsCounted: 0,
      lastUpdatedAt: null,
    };
  }
  return { state: 'KNOWN', reason: null, counted, excluded: excludedOut, oversold: counted.available < 0, locationsCounted: countedLevels, lastUpdatedAt: latest?.toISOString() ?? null };
}

export interface SnapshotFacts {
  locationId: string;
  observedAt: Date;
  available: number;
  onHand: number;
  committed: number;
  incoming: number;
}

export interface StockDay {
  date: string;
  /** Null before any counted location was observed. */
  onHand: number | null;
  available: number | null;
  committed: number | null;
  incoming: number | null;
  locationsObserved: number;
}

/**
 * The stock at the end of each store-local day, carried forward from the last observation at or before that moment.
 * Snapshots are written when stock changes (and once a day when it does not), so a day without one means "unchanged".
 * Before a location's first observation it contributes nothing, and a day before every counted location's first
 * observation is Unknown.
 */
export function dailyStockSeries(input: {
  dates: readonly string[];
  /** The last instant of each date in the store's timezone, same order as `dates`. */
  dayEnds: readonly Date[];
  snapshots: readonly SnapshotFacts[];
  rules: readonly LocationRule[];
}): StockDay[] {
  const counted = new Set(input.rules.filter((r) => r.counts).map((r) => r.locationId));
  const byLocation = new Map<string, SnapshotFacts[]>();
  for (const s of input.snapshots) {
    if (!counted.has(s.locationId)) continue;
    byLocation.set(s.locationId, [...(byLocation.get(s.locationId) ?? []), s]);
  }
  for (const list of byLocation.values()) list.sort((a, b) => a.observedAt.getTime() - b.observedAt.getTime());
  return input.dates.map((date, index): StockDay => {
    const end = input.dayEnds[index]!.getTime();
    let observed = 0;
    const total = zero();
    for (const list of byLocation.values()) {
      let last: SnapshotFacts | null = null;
      for (const s of list) {
        if (s.observedAt.getTime() > end) break;
        last = s;
      }
      if (!last) continue;
      observed += 1;
      total.onHand += last.onHand;
      total.available += last.available;
      total.committed += last.committed;
      total.incoming += last.incoming;
    }
    return observed === 0
      ? { date, onHand: null, available: null, committed: null, incoming: null, locationsObserved: 0 }
      : { date, onHand: total.onHand, available: total.available, committed: total.committed, incoming: total.incoming, locationsObserved: observed };
  });
}

export const INVENTORY_NOTES = [
  'Quantities are units. Available is what can be sold now; on hand is physical units; committed is promised to open orders; incoming is on its way.',
  'Only locations that count toward stock are summed. The rest is shown separately as excluded and is never added in.',
  'A variant Shopify does not track has no stock count: it is Unknown, never 0.',
] as const;
