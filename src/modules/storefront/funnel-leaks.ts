import { buildFunnel, sourceOf, type FunnelRow, type FunnelStages } from './storefront.model.js';

/**
 * Where a store loses orders (AHM-307). Pure.
 *
 * For each acquisition source and each funnel step, how many orders it lost compared with the store's own average rate for
 * that step, and compared with the same source in the previous period. A source with too few visits at a step is never ranked:
 * it is counted as "too few visits to judge". Nothing here is an ad-platform number. Collection is not recorded by the pixel,
 * so there is no collection view.
 */
export const LEAK_CONFIG = { minStepVisits: 30, maxRows: 10 } as const;

export const LEAK_STEPS = [
  { step: 'VISIT_TO_CART', label: 'Visit to add to cart', from: 'sessions', to: 'addToCartSessions' },
  { step: 'CART_TO_CHECKOUT', label: 'Cart to checkout', from: 'addToCartSessions', to: 'checkoutStartedSessions' },
  { step: 'CHECKOUT_TO_ORDER', label: 'Checkout to order', from: 'checkoutStartedSessions', to: 'purchaseSessions' },
] as const satisfies ReadonlyArray<{ step: string; label: string; from: keyof FunnelStages; to: keyof FunnelStages }>;
export type LeakStep = (typeof LEAK_STEPS)[number]['step'];

const round = (n: number, places = 4) => Math.round(n * 10 ** places) / 10 ** places;
const rate = (out: number, into: number) => (into > 0 ? Math.min(1, out / into) : null);

export interface LeakRow {
  source: { key: string; label: string };
  step: LeakStep;
  stepLabel: string;
  visits: number;
  rate: number;
  storeRate: number;
  previousRate: number | null;
  ordersLost: number;
  ordersLostVsPrevious: number | null;
}

export function funnelLeaks(current: FunnelRow[], previous: FunnelRow[] | null, days: string[], previousDays: string[]) {
  const cur = buildFunnel(current, days);
  const prev = previous ? buildFunnel(previous, previousDays) : null;
  const prevBySource = new Map((prev?.bySource ?? []).map((s) => [s.key, s]));
  const rows: LeakRow[] = [];
  let tooFew = 0;
  for (const step of LEAK_STEPS) {
    const storeRate = rate(cur.totals[step.to], cur.totals[step.from]);
    const toOrder = rate(cur.totals.purchaseSessions, cur.totals[step.from]);
    if (storeRate === null || toOrder === null) continue;
    for (const source of cur.bySource) {
      const visits = source[step.from];
      if (visits < LEAK_CONFIG.minStepVisits) {
        if (visits > 0) tooFew += 1;
        continue;
      }
      const r = rate(source[step.to], visits)!;
      const lostSessions = Math.max(0, visits * (storeRate - r));
      const before = prevBySource.get(source.key);
      const prevRate = before && before[step.from] >= LEAK_CONFIG.minStepVisits ? rate(before[step.to], before[step.from]) : null;
      rows.push({
        source: { key: source.key, label: source.label },
        step: step.step,
        stepLabel: step.label,
        visits,
        rate: round(r),
        storeRate: round(storeRate),
        previousRate: prevRate === null ? null : round(prevRate),
        // A lost session at an earlier step is only worth the share of such sessions that end in an order.
        ordersLost: round(lostSessions * toOrder, 1),
        ordersLostVsPrevious: prevRate === null ? null : round(Math.max(0, visits * (prevRate - r)) * toOrder, 1),
      });
    }
  }
  const ranked = rows.filter((r) => r.ordersLost >= 0.5).sort((a, b) => b.ordersLost - a.ordersLost || (b.ordersLostVsPrevious ?? 0) - (a.ordersLostVsPrevious ?? 0)).slice(0, LEAK_CONFIG.maxRows);
  return { ranked, hiddenForTooFewVisits: tooFew, minStepVisits: LEAK_CONFIG.minStepVisits, totals: cur.totals, previousTotals: prev?.totals ?? null };
}

/** Checkouts that started and never became an order, with what they were worth if each had been an average order. */
export function unfinishedCheckouts(current: FunnelStages, previous: FunnelStages | null, aov: number | null) {
  const count = (s: FunnelStages) => Math.max(0, s.checkoutStartedSessions - s.purchaseSessions);
  const n = count(current);
  return {
    count: n,
    previousCount: previous ? count(previous) : null,
    aov,
    estimatedRevenue: aov === null ? null : round(n * aov, 2),
    basis: 'Checkouts that started and did not end in an order, times the store’s average order value for the same dates. An estimate of what they could have been worth, not revenue.',
  };
}

const CHANNEL_NAMES: Record<string, string> = { PAID_SOCIAL: 'Paid social', PAID_SEARCH: 'Paid search', ORGANIC_SEARCH: 'Organic', ORGANIC_SOCIAL: 'Organic', EMAIL: 'Email', AFFILIATE: 'Referral', REFERRAL: 'Referral', DIRECT: 'Direct', OTHER: 'Other', UNKNOWN: 'Unknown' };

/** Channel groups (paid social, paid search, organic, direct, email, referral) that expand to sources, each step as a count and a share of visits. */
export function channelTable(rows: FunnelRow[], days: string[]) {
  const { bySource } = buildFunnel(rows, days);
  const groups = new Map<string, { channel: string; sources: typeof bySource }>();
  for (const s of bySource) {
    const name = CHANNEL_NAMES[s.channel ?? 'UNKNOWN'] ?? 'Other';
    const g = groups.get(name) ?? { channel: name, sources: [] };
    g.sources.push(s);
    groups.set(name, g);
  }
  const line = (label: string, s: FunnelStages) => ({
    label,
    sessions: s.sessions,
    addToCart: { count: s.addToCartSessions, shareOfVisits: rate(s.addToCartSessions, s.sessions) },
    checkout: { count: s.checkoutStartedSessions, shareOfVisits: rate(s.checkoutStartedSessions, s.sessions) },
    ordered: { count: s.purchaseSessions, shareOfVisits: rate(s.purchaseSessions, s.sessions) },
  });
  return [...groups.values()]
    .map((g) => {
      const sum = g.sources.reduce((t, s) => ({ sessions: t.sessions + s.sessions, productViewSessions: t.productViewSessions + s.productViewSessions, addToCartSessions: t.addToCartSessions + s.addToCartSessions, cartViewSessions: t.cartViewSessions + s.cartViewSessions, checkoutStartedSessions: t.checkoutStartedSessions + s.checkoutStartedSessions, checkoutCompletedSessions: t.checkoutCompletedSessions + s.checkoutCompletedSessions, purchaseSessions: t.purchaseSessions + s.purchaseSessions }), { sessions: 0, productViewSessions: 0, addToCartSessions: 0, cartViewSessions: 0, checkoutStartedSessions: 0, checkoutCompletedSessions: 0, purchaseSessions: 0 } as FunnelStages);
      return { ...line(g.channel, sum), sources: g.sources.map((s) => line(sourceOf(s.channel, s.provider, s.paid).label, s)) };
    })
    .sort((a, b) => b.sessions - a.sessions || a.label.localeCompare(b.label));
}
