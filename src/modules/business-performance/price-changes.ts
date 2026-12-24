/**
 * Price change results. Pure: price changes, days of sales and what else moved go in; before, after and a verdict come out.
 *
 * It says what happened after a price changed, never that the price caused it. `alsoChanged` lists the other things that moved.
 */
import { createHash } from 'node:crypto';

export const PRICE_CHANGE_CONFIG = {
  /** Longest side, in store days. */
  maxWindowDays: 28,
  /** Fewer complete days than this is too early to read. */
  minWindowDays: 7,
  /** Each side needs this many days the variant could be bought, and both together this many units. */
  minInStockDays: 5,
  minUnits: 20,
  /** A smaller move of profit per day than this share of the earlier figure is not a clear change. */
  minProfitMove: 0.1,
  /** An older price is read from orders only when it held for this many orders on this many days. */
  minOrders: 3,
  minOrderDays: 2,
  /** Days before the requested period that are read, so the price before the first change is known. */
  detectionLookbackDays: 60,
  /** A change read from orders is the same as a recorded one with the same new price this many days apart or less. */
  sameChangeDays: 3,
  adSpendMove: 0.2,
  discountMovePoints: 5,
  storeDemandMove: 0.2,
  storeDemandMinUnits: 50,
} as const;

export type PriceChangeSource = 'SHOPIFY' | 'ORDERS';
export type PriceChangeVerdict = 'BETTER' | 'WORSE' | 'NO_CLEAR_CHANGE' | 'TOO_EARLY' | 'NOT_ENOUGH_SALES' | 'COST_UNKNOWN';
export type AlsoChangedKey = 'AD_SPEND' | 'OUT_OF_STOCK' | 'DISCOUNTS' | 'ANOTHER_PRICE_CHANGE' | 'STORE_DEMAND';

/** One change of one variant on one store day. Several changes on the same day count as one: the first old price to the last new one. */
export interface PriceChange {
  id: string;
  variantId: string;
  productId: string;
  changedOn: string;
  oldPrice: number;
  newPrice: number;
  source: PriceChangeSource;
}

/** Orders of one variant at one unit price on one store day. */
export interface OrderPriceDay {
  variantId: string;
  productId: string;
  date: string;
  price: number;
  orders: number;
  firstLineId: string;
}

export interface PriceChangeSide {
  from: string;
  to: string;
  units: number;
  inStockDays: number;
  unitsPerDay: number | null;
  netRevenue: number | null;
  profitPerUnit: number | null;
  profitPerDay: number | null;
}

const DAY_MS = 86_400_000;
const round = (value: number, places = 2) => {
  const rounded = Math.round(value * 10 ** places) / 10 ** places;
  return rounded === 0 ? 0 : rounded;
};
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => dayNumber(to) - dayNumber(from);

function datesOf(from: string, days: number): string[] {
  return Array.from({ length: days }, (_, i) => shift(from, i));
}

/**
 * Price changes read from what past orders were charged. A price counts only once it held for several orders over more than
 * one day, and a later order at the current price clears a price that was only seen in passing, so one odd order is never a change.
 */
export function detectOrderPriceChanges(rows: readonly OrderPriceDay[]): PriceChange[] {
  const byVariant = new Map<string, OrderPriceDay[]>();
  for (const row of rows) {
    const list = byVariant.get(row.variantId);
    if (list) list.push(row);
    else byVariant.set(row.variantId, [row]);
  }
  const { minOrders, minOrderDays } = PRICE_CHANGE_CONFIG;
  const changes: PriceChange[] = [];
  for (const [variantId, list] of byVariant) {
    const days = new Map<string, OrderPriceDay[]>();
    for (const row of [...list].sort((a, b) => a.date.localeCompare(b.date) || b.orders - a.orders || a.price - b.price)) days.set(row.date, [...(days.get(row.date) ?? []), row]);
    let current: number | null = null;
    let seen = new Map<number, { firstDay: string; firstLineId: string; days: number; orders: number }>();
    for (const [date, dayRows] of days) {
      if (current !== null && dayRows.some((r) => r.price === current)) {
        for (const [price, tally] of seen) if (tally.firstDay < date) seen.delete(price);
      }
      for (const row of dayRows) {
        if (row.price === current) continue;
        const tally = seen.get(row.price) ?? { firstDay: date, firstLineId: row.firstLineId, days: 0, orders: 0 };
        seen.set(row.price, { ...tally, days: tally.days + 1, orders: tally.orders + row.orders });
      }
      const held = [...seen].filter(([, t]) => t.orders >= minOrders && t.days >= minOrderDays).sort((a, b) => b[1].orders - a[1].orders)[0];
      if (!held) continue;
      const [price, tally] = held;
      if (current !== null) {
        const id = `ord_${createHash('sha256').update(`${variantId}|${price}|${tally.firstLineId}`).digest('hex').slice(0, 32)}`;
        changes.push({ id, variantId, productId: dayRows[0]!.productId, changedOn: tally.firstDay, oldPrice: current, newPrice: price, source: 'ORDERS' });
      }
      current = price;
      seen = new Map();
    }
  }
  return changes;
}

/** Newest first, with a stable order inside a day. */
export const newestFirst = (a: PriceChange, b: PriceChange) => b.changedOn.localeCompare(a.changedOn) || a.id.localeCompare(b.id);

/** Drops a change read from orders when Shopify already recorded the same one. */
export function withoutRecorded(fromOrders: readonly PriceChange[], recorded: readonly PriceChange[]): PriceChange[] {
  return fromOrders.filter((o) => !recorded.some((r) => r.variantId === o.variantId && r.newPrice === o.newPrice && Math.abs(daysBetween(r.changedOn, o.changedOn)) <= PRICE_CHANGE_CONFIG.sameChangeDays));
}

export interface PriceChangeWindow {
  days: number;
  before: { from: string; to: string };
  after: { from: string; to: string };
  /** Another change of the same variant made the window shorter than it would have been. */
  cutByAnotherChange: boolean;
}

/** The same number of complete days on each side of the day of the change, which is on neither side. */
export function priceChangeWindow(changedOn: string, lastCompleteDay: string, otherChangeDays: readonly string[]): PriceChangeWindow {
  const available = Math.max(0, Math.min(PRICE_CHANGE_CONFIG.maxWindowDays, daysBetween(changedOn, lastCompleteDay)));
  const days = otherChangeDays.filter((d) => d !== changedOn).reduce((w, d) => Math.min(w, Math.abs(daysBetween(changedOn, d)) - 1), available);
  if (days === 0) return { days, before: { from: changedOn, to: changedOn }, after: { from: changedOn, to: changedOn }, cutByAnotherChange: available > 0 };
  return {
    days,
    before: { from: shift(changedOn, -days), to: shift(changedOn, -1) },
    after: { from: shift(changedOn, 1), to: shift(changedOn, days) },
    cutByAnotherChange: days < available,
  };
}

/** What one variant sold on one store day, from the stored line economics. */
export interface VariantDay {
  units: number;
  refundedUnits: number;
  /** Null when any line of the day has an unknown value. */
  netRevenue: number | null;
  profit: number | null;
  /** Lines whose figures are still being prepared, whose value is unknown, and whose product cost is unknown. */
  pendingLines: number;
  revenueUnknownLines: number;
  costUnknownLines: number;
  /** Before and after discounts. Null when Shopify gave no total for a line. */
  listTotal: number | null;
  discountTotal: number | null;
}

export interface PriceChangeInput {
  change: PriceChange;
  window: PriceChangeWindow;
  currency: string;
  days: ReadonlyMap<string, VariantDay>;
  outOfStock: ReadonlySet<string>;
  /** Before this day the variant or the store did not exist here yet. Null when neither is known. */
  firstSaleDay: string | null;
  /** Ad spend on this product per store day. Null when it could not be read. */
  adSpend: ReadonlyMap<string, number> | null;
  /** Units of every other product of the store per store day. */
  otherUnits: ReadonlyMap<string, number>;
  /** Other variants of the same product whose price changed on these days. */
  siblingChangeDays: ReadonlyArray<{ variantId: string; changedOn: string }>;
}

interface SideFacts {
  side: PriceChangeSide;
  soldUnits: number;
  pending: number;
  revenueUnknown: number;
  costUnknown: number;
  profitPerUnitRaw: number;
  profitPerDayRaw: number | null;
  outOfStockDays: number;
}

function sideFacts(range: { from: string; to: string }, input: PriceChangeInput): SideFacts {
  const dates = input.window.days === 0 ? [] : datesOf(range.from, input.window.days);
  let units = 0;
  let refunded = 0;
  let revenue: number | null = 0;
  let profit: number | null = 0;
  let inStockDays = 0;
  let outOfStockDays = 0;
  const unknown = { pending: 0, revenue: 0, cost: 0 };
  for (const date of dates) {
    if (input.firstSaleDay !== null && date < input.firstSaleDay) continue;
    if (input.outOfStock.has(date)) {
      outOfStockDays += 1;
      continue;
    }
    inStockDays += 1;
    const day = input.days.get(date);
    if (!day) continue;
    units += day.units;
    refunded += day.refundedUnits;
    revenue = revenue === null || day.netRevenue === null ? null : revenue + day.netRevenue;
    profit = profit === null || day.profit === null ? null : profit + day.profit;
    unknown.pending += day.pendingLines;
    unknown.revenue += day.revenueUnknownLines;
    unknown.cost += day.costUnknownLines;
  }
  const open = inStockDays > 0;
  const profitPerDayRaw = open && profit !== null ? profit / inStockDays : null;
  const net = units - refunded;
  return {
    side: {
      from: range.from,
      to: range.to,
      units,
      inStockDays,
      unitsPerDay: open ? round(units / inStockDays) : null,
      netRevenue: open && revenue !== null ? round(revenue) : null,
      profitPerUnit: open && profit !== null && net > 0 ? round(profit / net) : null,
      profitPerDay: profitPerDayRaw === null ? null : round(profitPerDayRaw),
    },
    soldUnits: units,
    pending: unknown.pending,
    revenueUnknown: unknown.revenue,
    costUnknown: unknown.cost,
    profitPerUnitRaw: profit !== null && net > 0 ? profit / net : 0,
    profitPerDayRaw,
    outOfStockDays,
  };
}

const amount = (value: number, currency: string) => `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${currency}`;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const direction = (before: number, after: number) => (after > before ? 'rose' : 'fell');

function sumOver(range: { from: string; to: string }, days: number, values: ReadonlyMap<string, number>) {
  return datesOf(range.from, days).reduce((sum, date) => sum + (values.get(date) ?? 0), 0);
}

function discountShare(range: { from: string; to: string }, input: PriceChangeInput): number | null {
  let list = 0;
  let discount = 0;
  for (const date of datesOf(range.from, input.window.days)) {
    const day = input.days.get(date);
    if (!day) continue;
    if (day.listTotal === null || day.discountTotal === null) return null;
    list += day.listTotal;
    discount += day.discountTotal;
  }
  return list > 0 ? (discount / list) * 100 : null;
}

function alsoChanged(input: PriceChangeInput, before: SideFacts, after: SideFacts): Array<{ key: AlsoChangedKey; text: string }> {
  const { window, currency } = input;
  const out: Array<{ key: AlsoChangedKey; text: string }> = [];
  if (window.days > 0) {
    if (input.adSpend) {
      const was = sumOver(window.before, window.days, input.adSpend) / window.days;
      const is = sumOver(window.after, window.days, input.adSpend) / window.days;
      const moved = was === 0 ? is > 0 : Math.abs(is - was) / was >= PRICE_CHANGE_CONFIG.adSpendMove;
      if (moved) out.push({ key: 'AD_SPEND', text: `Ad spend on this product ${direction(was, is)} from ${amount(round(was), currency)} to ${amount(round(is), currency)} a day.` });
    }
    if (before.outOfStockDays + after.outOfStockDays > 0) {
      out.push({ key: 'OUT_OF_STOCK', text: `It was out of stock on ${count(before.outOfStockDays, 'day')} before and ${count(after.outOfStockDays, 'day')} after. Those days are left out.` });
    }
    const discountBefore = discountShare(window.before, input);
    const discountAfter = discountShare(window.after, input);
    if (discountBefore !== null && discountAfter !== null && Math.abs(discountAfter - discountBefore) >= PRICE_CHANGE_CONFIG.discountMovePoints) {
      out.push({ key: 'DISCOUNTS', text: `Discounts on it ${direction(discountBefore, discountAfter)} from ${Math.round(discountBefore)}% to ${Math.round(discountAfter)}% of the listed price.` });
    }
  }
  const from = window.before.from;
  const to = window.after.to;
  const siblings = new Set(input.siblingChangeDays.filter((s) => s.changedOn >= from && s.changedOn <= to).map((s) => s.variantId)).size;
  if (window.cutByAnotherChange) out.push({ key: 'ANOTHER_PRICE_CHANGE', text: `Its price changed again close to this change, so only ${count(window.days, 'day')} on each side can be compared.` });
  else if (siblings > 0) out.push({ key: 'ANOTHER_PRICE_CHANGE', text: `The price of ${count(siblings, 'other variant')} of this product changed in the same days.` });
  if (window.days > 0) {
    const was = sumOver(window.before, window.days, input.otherUnits);
    const is = sumOver(window.after, window.days, input.otherUnits);
    if (was + is >= PRICE_CHANGE_CONFIG.storeDemandMinUnits && (was === 0 || Math.abs(is - was) / was >= PRICE_CHANGE_CONFIG.storeDemandMove)) {
      out.push({ key: 'STORE_DEMAND', text: `Sales of your other products ${direction(was, is)} from ${round(was / window.days, 1)} to ${round(is / window.days, 1)} units a day.` });
    }
  }
  return out;
}

function verdictOf(window: PriceChangeWindow, before: SideFacts, after: SideFacts): PriceChangeVerdict {
  const c = PRICE_CHANGE_CONFIG;
  if (window.days < c.minWindowDays) return 'TOO_EARLY';
  if (before.side.inStockDays < c.minInStockDays || after.side.inStockDays < c.minInStockDays || before.soldUnits + after.soldUnits < c.minUnits) return 'NOT_ENOUGH_SALES';
  if (before.profitPerDayRaw === null || after.profitPerDayRaw === null) return 'COST_UNKNOWN';
  const difference = after.profitPerDayRaw - before.profitPerDayRaw;
  // One standard error of the difference, with units per side as a Poisson count: a gap smaller than this is ordinary noise.
  const noise = Math.sqrt([before, after].reduce((sum, s) => sum + (s.profitPerUnitRaw ** 2 * s.soldUnits) / s.side.inStockDays ** 2, 0));
  if (Math.abs(difference) < Math.abs(before.profitPerDayRaw) * c.minProfitMove || Math.abs(difference) < noise || difference === 0) return 'NO_CLEAR_CHANGE';
  return difference > 0 ? 'BETTER' : 'WORSE';
}

/** Why profit is unknown, in the order a merchant can act on or wait for it. */
function unknownReason(before: SideFacts, after: SideFacts): string {
  if (before.pending + after.pending > 0) return 'Profit cannot be compared yet because the costs of some of these orders are still being prepared.';
  const revenue = before.revenueUnknown + after.revenueUnknown > 0;
  const cost = before.costUnknown + after.costUnknown > 0;
  if (revenue && cost) return 'Profit cannot be compared because the product cost is missing on some orders and a refund or sale has no recorded value.';
  if (revenue) return 'Profit cannot be compared because a refund or sale in these days has no recorded value.';
  return 'Profit cannot be compared because the product cost is missing for some of the units sold.';
}

function messageFor(verdict: PriceChangeVerdict, input: PriceChangeInput, before: SideFacts, after: SideFacts): string {
  const { window, currency, change } = input;
  if (verdict === 'TOO_EARLY') {
    if (window.cutByAnotherChange) return `Its price changed again within ${count(PRICE_CHANGE_CONFIG.minWindowDays, 'day')}, so there are too few days at one price to compare.`;
    return `There ${window.days === 1 ? 'is' : 'are'} ${window.days === 0 ? 'no complete days' : count(window.days, 'complete day')} since the change; a comparison needs ${PRICE_CHANGE_CONFIG.minWindowDays}.`;
  }
  if (verdict === 'NOT_ENOUGH_SALES') {
    const c = PRICE_CHANGE_CONFIG;
    if (before.side.inStockDays < c.minInStockDays || after.side.inStockDays < c.minInStockDays) return `It could be bought on ${count(before.side.inStockDays, 'day')} before and ${count(after.side.inStockDays, 'day')} after the change, too few to compare.`;
    return `It sold ${count(before.soldUnits + after.soldUnits, 'unit')} in the ${window.days} days before and after the change, too few to compare.`;
  }
  if (verdict === 'COST_UNKNOWN') return unknownReason(before, after);
  const profits = `${amount(before.side.profitPerDay!, currency)} a day before and ${amount(after.side.profitPerDay!, currency)} a day after`;
  const prices = `the price went from ${amount(change.oldPrice, currency)} to ${amount(change.newPrice, currency)}`;
  if (verdict === 'NO_CLEAR_CHANGE') return `Profit is about the same since ${prices}: ${profits}.`;
  return `Profit is ${verdict === 'BETTER' ? 'higher' : 'lower'} since ${prices}: ${profits}.`;
}

/** Before, after, what moved with it and a verdict for one price change. */
export function evaluatePriceChange(input: PriceChangeInput) {
  const { change, window } = input;
  const before = sideFacts(window.before, input);
  const after = sideFacts(window.after, input);
  const verdict = verdictOf(window, before, after);
  const early = verdict === 'TOO_EARLY';
  const unitsBefore = before.side.inStockDays > 0 ? before.soldUnits / before.side.inStockDays : null;
  const unitsAfter = after.side.inStockDays > 0 ? after.soldUnits / after.side.inStockDays : null;
  const difference = before.profitPerDayRaw === null || after.profitPerDayRaw === null ? null : after.profitPerDayRaw - before.profitPerDayRaw;
  return {
    changedOn: change.changedOn,
    oldPrice: change.oldPrice,
    newPrice: change.newPrice,
    changePercent: round(((change.newPrice - change.oldPrice) / change.oldPrice) * 100, 1),
    source: change.source,
    windowDays: window.days,
    before: before.side,
    after: after.side,
    change: {
      unitsPerDayPercent: early || unitsBefore === null || unitsAfter === null || unitsBefore === 0 ? null : round(((unitsAfter - unitsBefore) / unitsBefore) * 100, 1),
      profitPerDay: early || difference === null ? null : round(difference),
      profitTotal: early || difference === null ? null : round(difference * after.side.inStockDays),
    },
    verdict,
    alsoChanged: alsoChanged(input, before, after),
    message: messageFor(verdict, input, before, after),
  };
}

export type PriceChangeResult = ReturnType<typeof evaluatePriceChange>;
