/**
 * The top block of the Ads screen (AHM-319) on real data. Pure: per-platform totals for a period and the one before it go
 * in, one view per platform tab comes out, every figure in the shared metric shape.
 *
 *  - Platform figures are the platform's own count. Units, price and discount are Shopify orders credited to the platform.
 *  - A figure a platform does not report is Unknown (null), never 0. "All platforms" is only worked out when every platform
 *    that ran in the period reports what the figure needs, so it never divides one platform's value by everyone's spend.
 *  - A platform with days in another currency is only partly known: nothing is converted, so its figures are Unknown.
 *  - Rates are percentages (0 to 100).
 */
import { totalSalesValue } from '../../lib/ad-sales-value.js';
import { alignSeries, buildMetric, dayKeys, unionMissing, type Metric, type MetricGoodWhen, type MetricMissing, type MetricSeries } from '../analytics-core/index.js';
import { ADS_PROVIDERS, campaignAimLabel, type AdsProvider } from './ads-labels.js';

export interface BoardTotals {
  spend: number;
  impressions: number;
  clicks: number;
  purchases: number | null;
  purchaseValue: number | null;
}
export interface BoardDay extends BoardTotals { date: string }
export interface BoardCredited { orders: number; units: number | null; subtotal: number | null; discounts: number | null }
export interface BoardPeriod {
  /** Days in the store currency. A day the platform sent nothing for is absent. */
  days: BoardDay[];
  /** Some days are in another currency and were left out, so no total is fully known. */
  partial: boolean;
  /** Why it is partial. */
  missing?: MetricMissing[];
  landingPageViews: number | null;
  addToCart: number | null;
  /** Impression-weighted mean of the daily frequency; null when the platform reports none. */
  frequency: { weighted: number; impressions: number } | null;
  /** Spend and views by what the campaigns are for, as the platform names it. */
  aims: BoardAim[];
  credited: BoardCredited;
}
export interface BoardAim { aim: string | null; spend: number; impressions: number }
export interface BoardPlatformInput {
  provider: AdsProvider;
  current: BoardPeriod;
  previous: BoardPeriod;
  /** Ads that show fatigue symptoms by the shared rule; null when no ad could be judged. */
  fatiguedAds: number | null;
}
export interface BoardInput {
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
  platforms: BoardPlatformInput[];
  /** Order value of credited, delivered orders. Null without a courier; a period's figure is null when no order has attribution evidence. */
  delivered: { current: number | null; previous: number | null } | null;
}

export type AdsBoardKey = 'all' | 'meta' | 'tiktok' | 'google';
const KEY: Record<AdsProvider, Exclude<AdsBoardKey, 'all'>> = { META: 'meta', TIKTOK: 'tiktok', GOOGLE_ADS: 'google' };

const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;
const ratio = (a: number | null, b: number | null, k = 1) => (a !== null && b !== null && b > 0 ? round((a / b) * k) : null);
/** Sums figures; null as soon as one part is not reported. */
const strict = (values: Array<number | null>) => (values.length === 0 || values.some((v) => v === null) ? null : values.reduce<number>((t, v) => t + (v as number), 0));
/** Sums one platform's own days: a quiet day without conversions does not make the period unknown, no report at all does. */
const reported = (values: Array<number | null>) => (values.some((v) => v !== null) ? values.reduce<number>((t, v) => t + (v ?? 0), 0) : null);

function totalsOf(days: BoardTotals[]): BoardTotals | null {
  if (days.length === 0) return null;
  return {
    spend: days.reduce((t, d) => t + d.spend, 0),
    impressions: days.reduce((t, d) => t + d.impressions, 0),
    clicks: days.reduce((t, d) => t + d.clicks, 0),
    purchases: reported(days.map((d) => d.purchases)),
    purchaseValue: totalSalesValue(days.map((d) => ({ conversions: d.purchases, conversionValue: d.purchaseValue }))),
  };
}
function combine(parts: BoardTotals[]): BoardTotals | null {
  if (parts.length === 0) return null;
  return {
    spend: parts.reduce((t, p) => t + p.spend, 0),
    impressions: parts.reduce((t, p) => t + p.impressions, 0),
    clicks: parts.reduce((t, p) => t + p.clicks, 0),
    purchases: strict(parts.map((p) => p.purchases)),
    purchaseValue: strict(parts.map((p) => p.purchaseValue)),
  };
}

type Pick = (t: BoardTotals) => number | null;
const PICK = {
  spend: (t) => round(t.spend, 2),
  clicks: (t) => t.clicks,
  purchases: (t) => t.purchases,
  roas: (t) => ratio(t.purchaseValue, t.spend),
  costPerSale: (t) => ratio(t.spend, t.purchases),
  costPerClick: (t) => ratio(t.spend, t.clicks),
  cpm: (t) => ratio(t.spend, t.impressions, 1000),
  clickRate: (t) => ratio(t.clicks, t.impressions, 100),
  clickToPurchase: (t) => ratio(t.purchases, t.clicks, 100),
  orderValue: (t) => ratio(t.purchaseValue, t.purchases),
} satisfies Record<string, Pick>;

function viewOf(input: BoardInput, platforms: BoardPlatformInput[], all: boolean) {
  type Side = 'current' | 'previous';
  /** Only platforms that ran in the period count: a connected account with no ads must not make the others Unknown. */
  const ran = (side: Side) => platforms.filter((p) => p[side].days.length > 0 || p[side].partial);
  const isPartial = (side: Side) => ran(side).some((p) => p[side].partial);
  const known = (side: Side) => combine(ran(side).flatMap((p) => totalsOf(p[side].days) ?? []));
  const totals = { current: known('current'), previous: known('previous') };
  const partial = { current: isPartial('current'), previous: isPartial('previous') };

  const lacks = unionMissing(...ran('current').map((p) => (p.current.partial ? p.current.missing : [])));

  /** `partly`: the days of a period that is not whole, which have no value of their own. */
  const daily = (side: Side, pick: Pick, partly: boolean) => {
    const byDate = new Map<string, BoardTotals[]>();
    if (partial[side] === partly) for (const p of ran(side)) for (const d of p[side].days) byDate.set(d.date, [...(byDate.get(d.date) ?? []), d]);
    return new Map([...byDate].map(([date, rows]) => [date, pick(combine(rows)!)]));
  };
  const series = (pick: Pick): MetricSeries =>
    alignSeries({ dates: dayKeys(input.from, input.to), values: daily('current', pick, false), previousDates: dayKeys(input.previousFrom, input.previousTo), previousValues: daily('previous', pick, false), known: daily('current', pick, true), previousKnown: daily('previous', pick, true) });
  const metric = (pick: Pick, goodWhen: MetricGoodWhen, withSeries = true, over = platforms): Metric => {
    const value = (side: Side) => (partial[side] || totals[side] === null ? null : pick(totals[side]));
    return buildMetric({
      value: value('current'),
      // Only a plain sum has an "at least" figure; a ratio over part of the days is not a lower bound.
      knownValue: partial.current && pick === PICK.spend && totals.current ? pick(totals.current) : null,
      previous: value('previous'),
      goodWhen,
      series: withSeries ? series(pick) : null,
      sources: over.map((p) => p.provider),
      missing: lacks,
    });
  };
  const summed = (pick: (p: BoardPeriod) => number | null, goodWhen: MetricGoodWhen) =>
    buildMetric({
      value: strict(ran('current').map((p) => pick(p.current))),
      previous: strict(ran('previous').map((p) => pick(p.previous))),
      goodWhen,
      sources: platforms.map((p) => p.provider),
    });

  const credited = (side: Side): BoardCredited | null => {
    const parts = platforms.map((p) => p[side].credited).filter((c) => c.orders > 0);
    return parts.length === 0 ? null : { orders: parts.reduce((t, c) => t + c.orders, 0), units: strict(parts.map((c) => c.units)), subtotal: strict(parts.map((c) => c.subtotal)), discounts: strict(parts.map((c) => c.discounts)) };
  };
  const cc = credited('current');
  const cp = credited('previous');
  const shopify = (pick: (c: BoardCredited) => number | null, goodWhen: MetricGoodWhen) => buildMetric({ value: cc && pick(cc), previous: cp && pick(cp), goodWhen, sources: ['SHOPIFY'] });

  /** What the money went to, largest first. A view costs more or less depending on what a campaign is for, so this explains the CPM. */
  const objectives = () => {
    const byLabel = new Map<string, Record<Side, { spend: number; impressions: number } | null>>();
    for (const side of ['current', 'previous'] as const)
      for (const p of ran(side))
        for (const row of p[side].aims) {
          const label = campaignAimLabel(row.aim);
          const sides = byLabel.get(label) ?? { current: null, previous: null };
          sides[side] = { spend: (sides[side]?.spend ?? 0) + row.spend, impressions: (sides[side]?.impressions ?? 0) + row.impressions };
          byLabel.set(label, sides);
        }
    const figure = (sides: Record<Side, { spend: number; impressions: number } | null>, pick: (t: { spend: number; impressions: number }) => number | null, goodWhen: MetricGoodWhen, atLeast = false) =>
      buildMetric({
        value: partial.current || !sides.current ? null : pick(sides.current),
        knownValue: atLeast && partial.current && sides.current ? pick(sides.current) : null,
        previous: partial.previous || !sides.previous ? null : pick(sides.previous),
        missing: lacks,
        goodWhen,
        sources: platforms.map((p) => p.provider),
      });
    return [...byLabel]
      .filter(([, sides]) => (sides.current?.spend ?? 0) > 0)
      .sort(([a, x], [b, y]) => y.current!.spend - x.current!.spend || a.localeCompare(b))
      .map(([label, sides]) => ({ label, spend: figure(sides, (t) => round(t.spend, 2), 'up', true), cpm: figure(sides, (t) => ratio(t.spend, t.impressions, 1000), 'down') }));
  };

  // Frequency and fatigue exist only where the platform reports frequency, so "All" speaks for those platforms and names them.
  const frequencyOf = (side: Side) => {
    const parts = platforms.flatMap((p) => p[side].frequency ?? []);
    const impressions = parts.reduce((t, f) => t + f.impressions, 0);
    return impressions > 0 ? round(parts.reduce((t, f) => t + f.weighted, 0) / impressions, 2) : null;
  };
  const judged = platforms.filter((p) => p.fatiguedAds !== null);

  const spendOf = (side: Side) => (partial[side] || !totals[side] ? null : totals[side].spend);
  return {
    /** Spend by day, for the spend tiles. */
    spend: metric(PICK.spend, 'up'),
    roas: metric(PICK.roas, 'up'),
    roasDelivered:
      all && input.delivered
        ? buildMetric({ value: ratio(input.delivered.current, spendOf('current')), previous: ratio(input.delivered.previous, spendOf('previous')), goodWhen: 'up', state: 'COURIER_CONFIRMED', missing: lacks, sources: ['SHOPIFY', 'BOSTA', ...platforms.map((p) => p.provider)] })
        : null,
    tiles: {
      costPerSale: metric(PICK.costPerSale, 'down'),
      costPerClick: metric(PICK.costPerClick, 'down'),
      cpm: metric(PICK.cpm, 'down'),
      clickRate: metric(PICK.clickRate, 'up'),
      clickToPurchase: metric(PICK.clickToPurchase, 'up'),
      orderValue: metric(PICK.orderValue, 'up'),
    },
    drill: {
      objectives: objectives(),
      frequency: buildMetric({ value: frequencyOf('current'), previous: frequencyOf('previous'), goodWhen: 'down', sources: platforms.filter((p) => p.current.frequency).map((p) => p.provider) }),
      fatiguedAds: buildMetric({ value: judged.length ? judged.reduce((t, p) => t + p.fatiguedAds!, 0) : null, goodWhen: 'down', sources: judged.map((p) => p.provider) }),
      steps: [
        { key: 'clicks', label: 'Clicks', value: metric(PICK.clicks, 'up', false) },
        { key: 'landing', label: 'Landing page views', value: summed((p) => p.landingPageViews, 'up') },
        { key: 'cart', label: 'Added to cart', value: summed((p) => p.addToCart, 'up') },
        { key: 'purchases', label: 'Purchases', value: metric(PICK.purchases, 'up', false) },
      ],
      unitsPerOrder: shopify((c) => ratio(c.units, c.orders), 'up'),
      averagePrice: shopify((c) => ratio(c.subtotal, c.units), 'up'),
      averageDiscount: shopify((c) => ratio(c.discounts, c.orders), 'down'),
    },
    row: {
      spend: metric(PICK.spend, 'up', false),
      roas: metric(PICK.roas, 'up', false),
      costPerSale: metric(PICK.costPerSale, 'down', false),
      clickToPurchase: metric(PICK.clickToPurchase, 'up', false),
      orderValue: metric(PICK.orderValue, 'up', false),
    },
  };
}

/** One view for "All platforms" and one per connected platform, each with its by-platform rows. */
export function buildAdsBoard(input: BoardInput) {
  const platforms = ADS_PROVIDERS.flatMap((provider) => input.platforms.filter((p) => p.provider === provider));
  const views = platforms.map((p) => ({ key: KEY[p.provider], ...viewOf(input, [p], false) }));
  const rows = views.map(({ key, row }) => ({ channel: key, ...row }));
  const { row: _all, ...all } = viewOf(input, platforms, true);
  void _all;
  return {
    platforms: views.map((v) => v.key),
    views: Object.fromEntries([
      ['all', { ...all, platforms: rows }],
      ...views.map(({ key, row, ...view }) => [key, { ...view, platforms: [{ channel: key, ...row }] }]),
    ]) as Partial<Record<AdsBoardKey, Omit<ReturnType<typeof viewOf>, 'row'> & { platforms: typeof rows }>>,
  };
}
