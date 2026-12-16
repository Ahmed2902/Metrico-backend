/**
 * Discounts: what they cost in margin and whether discount buyers come back (AHM-309). Pure: no database, no clock, no customer
 * personal data (a customer is only a store-scoped hash and never leaves this function).
 *
 *  - An order is discounted when it carries a discount code or a discount amount above 0. Discounted and full-price orders always add
 *    up to all orders in the range.
 *  - Margin is contribution over net revenue, over the orders where both are known. The orders left out are counted (`known` of `total`).
 *  - "Came back" uses the Customers screen's own definition: the customer has a later order (Shopify's order index above 1, or 2+ orders read).
 *    It is only judged for first-time buyers whose first order is in the range (index 1), and a customer who cannot be identified is left out.
 *  - A group with too few orders to judge says so; it never shows a rate on a handful of buyers.
 */
export interface DiscountOrderFact {
  orderId: string;
  customerKey: string | null;
  customerOrderIndex: number | null;
  /** Store-local day, `YYYY-MM-DD`. */
  date: string;
  netRevenue: number | null;
  contribution: number | null;
  /** Discount amount on the order. Null when not known. */
  discount: number | null;
  discountCodes: readonly string[];
}

export const MIN_CODE_ORDERS = 5;
export const MIN_BUYERS_TO_JUDGE = 10;
export const TOP_CODES = 5;

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const ratio = (part: number, whole: number) => (whole > 0 ? round(part / whole, 4) : null);

export const isDiscounted = (f: Pick<DiscountOrderFact, 'discount' | 'discountCodes'>) => f.discountCodes.length > 0 || (f.discount ?? 0) > 0;

function margin(facts: readonly DiscountOrderFact[]) {
  const known = facts.filter((f) => f.netRevenue !== null && f.contribution !== null);
  const revenue = known.reduce((s, f) => s + (f.netRevenue ?? 0), 0);
  const contribution = known.reduce((s, f) => s + (f.contribution ?? 0), 0);
  return { pct: revenue > 0 ? round((contribution / revenue) * 100, 1) : null, known: known.length, total: facts.length };
}

function given(facts: readonly DiscountOrderFact[]) {
  const known = facts.filter((f) => f.discount !== null);
  return { amount: known.length === facts.length ? round(known.reduce((s, f) => s + (f.discount ?? 0), 0)) : null, knownAmount: round(known.reduce((s, f) => s + (f.discount ?? 0), 0)), known: known.length, total: facts.length };
}

/** First-time buyers in `group` who ordered again, by the Customers definition. `allFacts` holds every order read (not only the range). */
function buyers(group: readonly DiscountOrderFact[], allFacts: readonly DiscountOrderFact[]) {
  const later = new Map<string, boolean>();
  for (const f of allFacts) {
    if (!f.customerKey) continue;
    if ((f.customerOrderIndex ?? 0) > 1) later.set(f.customerKey, true);
  }
  const first = group.filter((f) => f.customerKey !== null && f.customerOrderIndex === 1);
  const keys = new Set(first.map((f) => f.customerKey!));
  const cameBack = [...keys].filter((k) => later.get(k) === true).length;
  const judged = keys.size >= MIN_BUYERS_TO_JUDGE;
  return { firstTimeBuyers: keys.size, cameBack: judged ? cameBack : null, cameBackRate: judged ? ratio(cameBack, keys.size) : null, enoughToJudge: judged };
}

export function buildDiscountSummary(facts: readonly DiscountOrderFact[], range: { from: string; to: string }) {
  const inRange = facts.filter((f) => f.date >= range.from && f.date <= range.to);
  const discounted = inRange.filter(isDiscounted);
  const full = inRange.filter((f) => !isDiscounted(f));

  const byCode = new Map<string, DiscountOrderFact[]>();
  for (const f of discounted) {
    // An order with two codes cannot say which one did what, so it is not credited to either.
    if (f.discountCodes.length !== 1) continue;
    const code = f.discountCodes[0]!.trim().toUpperCase();
    if (code) byCode.set(code, [...(byCode.get(code) ?? []), f]);
  }
  const codes = [...byCode.entries()]
    .filter(([, group]) => group.length >= MIN_CODE_ORDERS)
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, TOP_CODES)
    .map(([code, group]) => ({ code, orders: group.length, discountGiven: given(group), margin: margin(group), ...buyers(group, facts) }));

  return {
    range,
    orders: { total: inRange.length, discounted: discounted.length, fullPrice: full.length, discountedShare: ratio(discounted.length, inRange.length) },
    discountGiven: given(discounted),
    margin: { discounted: margin(discounted), fullPrice: margin(full) },
    firstTimeBuyers: { withDiscount: buyers(discounted, facts), fullPrice: buyers(full, facts) },
    topCodes: codes,
    note: 'Discounted and full-price orders add up to all orders. Margin is contribution before ads over net revenue, on orders where both are known. A discounted order that is refused or returned does not count as revenue when a courier is connected.',
  };
}
