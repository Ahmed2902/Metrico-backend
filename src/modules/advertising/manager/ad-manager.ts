/**
 * Ad manager table (Analify parity). Pure: no database, no clock.
 *
 * One row per campaign or ad with the columns a media buyer scans: spend, results, cost per result, revenue, funnel rates,
 * budget use, days live and a daily spend series. Rules:
 *  - A figure the platform does not report is Unknown (null), never 0. Funnel actions (add to cart, landing page views, video
 *    plays) are stored for Meta only; other platforms show null.
 *  - Reach and frequency are not additive across days, so they are shown for a single-day range only.
 *  - Conversions and revenue are what the platform attributes to itself, not Shopify revenue.
 */
import { totalSalesValue } from '../../../lib/ad-sales-value.js';

const round = (n: number, places = 2) => Math.round(n * 10 ** places) / 10 ** places;
const ratio = (num: number | null, den: number | null, places = 4) => (num !== null && den !== null && den > 0 ? round(num / den, places) : null);

export interface ActionMetric {
  action_type?: string;
  value?: number | string | null;
}

export interface DayFact {
  date: string;
  spend: number;
  impressions: number;
  reach: number | null;
  clicks: number;
  conversions: number | null;
  conversionValue: number | null;
  /** Funnel facts; present for Meta ad-level rows only. */
  funnel: { addToCart: number | null; landingPageViews: number | null; linkClicks: number | null; outboundClicks: number | null; video3s: number | null; thruplay: number | null } | null;
}

/** Funnel facts from Meta's stored provider metrics. A missing action is null, not 0. */
export function funnelOf(providerMetrics: unknown): DayFact['funnel'] {
  if (!providerMetrics || typeof providerMetrics !== 'object') return null;
  const pm = providerMetrics as Record<string, unknown>;
  const actions = Array.isArray(pm.actions) ? (pm.actions as ActionMetric[]) : null;
  const sum = (list: unknown, types?: string[]): number | null => {
    if (!Array.isArray(list)) return null;
    const hits = (list as ActionMetric[]).filter((a) => !types || (a.action_type !== undefined && types.includes(a.action_type)));
    if (hits.length === 0) return null;
    return hits.reduce((s, a) => s + (Number(a.value) || 0), 0);
  };
  const first = (types: string[]) => types.reduce<number | null>((found, type) => found ?? sum(actions, [type]), null);
  const video = (pm.videoMetrics ?? {}) as Record<string, unknown>;
  const inline = typeof pm.inlineLinkClicks === 'number' ? pm.inlineLinkClicks : pm.inlineLinkClicks == null ? null : Number(pm.inlineLinkClicks);
  return {
    // Meta sends the same event under several names. The first name present is read; adding them would count it twice.
    addToCart: first(['omni_add_to_cart', 'offsite_conversion.fb_pixel_add_to_cart', 'add_to_cart']),
    landingPageViews: first(['omni_landing_page_view', 'landing_page_view']),
    linkClicks: Number.isFinite(inline) ? inline : null,
    outboundClicks: sum(pm.outboundClicks),
    video3s: sum(video.sec3),
    thruplay: sum(video.thruplay),
  };
}

interface Sums {
  spend: number;
  impressions: number;
  clicks: number;
  results: number | null;
  revenue: number | null;
  reach: number | null;
  addToCart: number | null;
  landingPageViews: number | null;
  linkClicks: number | null;
  outboundClicks: number | null;
  video3s: number | null;
  thruplay: number | null;
}

const addNullable = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

export function sumFacts(facts: DayFact[]): Sums {
  const s: Sums = { spend: 0, impressions: 0, clicks: 0, results: null, revenue: null, reach: null, addToCart: null, landingPageViews: null, linkClicks: null, outboundClicks: null, video3s: null, thruplay: null };
  for (const f of facts) {
    s.spend += f.spend;
    s.impressions += f.impressions;
    s.clicks += f.clicks;
    s.results = addNullable(s.results, f.conversions);
    s.reach = addNullable(s.reach, f.reach);
    if (f.funnel) {
      s.addToCart = addNullable(s.addToCart, f.funnel.addToCart);
      s.landingPageViews = addNullable(s.landingPageViews, f.funnel.landingPageViews);
      s.linkClicks = addNullable(s.linkClicks, f.funnel.linkClicks);
      s.outboundClicks = addNullable(s.outboundClicks, f.funnel.outboundClicks);
      s.video3s = addNullable(s.video3s, f.funnel.video3s);
      s.thruplay = addNullable(s.thruplay, f.funnel.thruplay);
    }
  }
  s.revenue = totalSalesValue(facts);
  s.spend = round(s.spend, 6);
  return s;
}

/** Every derived column from the sums, so a row and the totals row use the same formulas. */
export function columnsOf(s: Sums, opts: { singleDay: boolean }) {
  return {
    spend: round(s.spend),
    impressions: s.impressions,
    clicks: s.clicks,
    results: s.results,
    revenue: s.revenue === null ? null : round(s.revenue),
    roas: ratio(s.revenue, s.spend > 0 ? s.spend : null, 2),
    costPerResult: ratio(s.spend, s.results, 2),
    costPerPurchase: ratio(s.spend, s.results, 2),
    costPerAddToCart: ratio(s.spend, s.addToCart, 2),
    cpm: s.impressions > 0 ? round((s.spend / s.impressions) * 1000, 2) : null,
    ctrLink: ratio(s.linkClicks, s.impressions),
    lpvRate: ratio(s.landingPageViews, s.linkClicks),
    atcRate: ratio(s.addToCart, s.landingPageViews),
    cvr: ratio(s.results, s.landingPageViews),
    reach: opts.singleDay ? s.reach : null,
    frequency: opts.singleDay ? ratio(s.impressions, s.reach, 2) : null,
    creative: {
      threeSecondViewRate: ratio(s.video3s, s.impressions),
      holdRate: ratio(s.thruplay, s.video3s),
      outboundCtr: ratio(s.outboundClicks, s.impressions),
      clickToPurchase: ratio(s.results, s.linkClicks),
      averageOrder: ratio(s.revenue, s.results, 2),
    },
  };
}
export type Columns = ReturnType<typeof columnsOf>;

export type StatusGroup = 'ACTIVE' | 'PAUSED' | 'OTHER';
export function statusGroup(effectiveStatus: string | null, status: string | null): StatusGroup {
  const v = (effectiveStatus ?? status ?? '').toUpperCase();
  if (v.includes('ACTIVE') || v === 'ENABLE' || v === 'ENABLED') return 'ACTIVE';
  if (v.includes('PAUSE') || v === 'DISABLE' || v === 'DISABLED') return 'PAUSED';
  return 'OTHER';
}

export interface ManagerIdentity {
  id: string;
  name: string;
  status: string | null;
  effectiveStatus: string | null;
  provider: string;
  accountName: string;
  currency: string | null;
  objective: string | null;
  budgetAmount: number | null;
  budgetMode: string | null;
  campaign: { id: string; name: string } | null;
  /** Artwork of an ad (ad level only). Null when the platform gave none or the creative was deleted. */
  media: { format: string | null; imageUrl: string | null; thumbnailUrl: string | null; videoId: string | null } | null;
}

/** Spend as a share of the budget over the range: daily budgets are multiplied by the days in range, lifetime budgets used as is. Null when there is no budget. */
export function budgetUse(spend: number, budget: number | null, mode: string | null, days: number): number | null {
  if (budget === null || budget <= 0) return null;
  const m = (mode ?? '').toUpperCase();
  if (m.includes('DAILY')) return round(spend / (budget * days), 4);
  if (m.includes('LIFETIME') || m.includes('TOTAL')) return round(spend / budget, 4);
  return null;
}

export function buildRow(identity: ManagerIdentity, facts: DayFact[], range: { dates: string[] }) {
  const sums = sumFacts(facts);
  const byDate = new Map<string, number>();
  for (const f of facts) byDate.set(f.date, (byDate.get(f.date) ?? 0) + f.spend);
  const activity: 'SPENDING' | 'NO_SPEND' = sums.spend > 0 ? 'SPENDING' : 'NO_SPEND';
  return {
    ...identity,
    statusGroup: statusGroup(identity.effectiveStatus, identity.status),
    activity,
    ...columnsOf(sums, { singleDay: range.dates.length === 1 }),
    budget: identity.budgetAmount === null ? null : { amount: identity.budgetAmount, mode: identity.budgetMode },
    spendShareOfBudget: budgetUse(sums.spend, identity.budgetAmount, identity.budgetMode, range.dates.length),
    daysLive: new Set(facts.filter((f) => f.spend > 0).map((f) => f.date)).size,
    /** Daily spend; a day the platform sent no row for is null, not 0. */
    spendSeries: range.dates.map((date) => ({ date, spend: byDate.has(date) ? round(byDate.get(date) as number) : null })),
    _facts: facts,
  };
}
export type ManagerRow = Omit<ReturnType<typeof buildRow>, '_facts'>;

export const SORT_KEYS = ['spend', 'results', 'revenue', 'roas', 'costPerResult', 'cpm', 'ctrLink', 'impressions', 'clicks', 'daysLive', 'name'] as const;
export type SortKey = (typeof SORT_KEYS)[number];

export function arrange(
  rows: Array<ReturnType<typeof buildRow>>,
  opts: { status: 'ALL' | StatusGroup; activity: 'ALL' | 'SPENDING' | 'NO_SPEND'; provider: string; sort: SortKey; direction: 'asc' | 'desc'; page: number; limit: number; singleDay: boolean },
) {
  const counts = {
    byProvider: tally(rows.map((r) => r.provider)),
    byStatus: tally(rows.map((r) => r.statusGroup)),
    byActivity: tally(rows.map((r) => r.activity)),
  };
  const filtered = rows.filter((r) => (opts.status === 'ALL' || r.statusGroup === opts.status) && (opts.activity === 'ALL' || r.activity === opts.activity) && (opts.provider === 'ALL' || r.provider === opts.provider));
  const key = (r: (typeof rows)[number]) => (opts.sort === 'name' ? r.name.toLowerCase() : (r[opts.sort as Exclude<SortKey, 'name'>] as number | null));
  const sorted = [...filtered].sort((a, b) => {
    const x = key(a);
    const y = key(b);
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return (x < y ? -1 : x > y ? 1 : 0) * (opts.direction === 'asc' ? 1 : -1);
  });
  const currencies = new Set(filtered.map((r) => r.currency));
  const mixed = currencies.size > 1;
  const totals = mixed ? null : columnsOf(sumFacts(filtered.flatMap((r) => r._facts)), { singleDay: opts.singleDay });
  const start = (opts.page - 1) * opts.limit;
  return {
    counts,
    total: filtered.length,
    totals,
    totalsNote: mixed ? 'The filtered rows use more than one currency, so totals are not summed. Filter by account or currency.' : null,
    items: sorted.slice(start, start + opts.limit).map(({ _facts, ...row }) => row),
  };
}

const tally = (values: string[]) => values.reduce<Record<string, number>>((m, v) => ({ ...m, [v]: (m[v] ?? 0) + 1 }), {});
