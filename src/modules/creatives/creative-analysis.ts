/**
 * Creative analysis (AHM-242). Pure: daily ad rows go in, a per-creative read with hook, hold, retention, funnel and a
 * plain-language diagnosis comes out.
 *
 * Rules that hold everywhere in this file:
 *  - A number the platform did not report is null, never 0. Image ads have no video section, and a platform that does not
 *    report a video field leaves it Unknown with the reason.
 *  - Platform numbers stay labelled as the platform's own. Purchases here are what the platform reports (the Shopify and
 *    first-party view of the same ad is the top-creatives ranking, which says which basis it used).
 *  - A diagnosis compares an ad with the account's own median for the same platform and media type, never with an
 *    invented industry benchmark. It stays quiet below its minimum sample or with fewer than MIN_PEERS comparable ads.
 *
 * Definitions differ by platform and are stated on every item:
 *  - Meta hook rate = 3-second video plays / impressions; hold rate = ThruPlays / 3-second video plays.
 *  - TikTok hook rate = 2-second views / impressions; hold rate = 6-second views / 2-second views.
 */
import { totalSalesValue } from '../../lib/ad-sales-value.js';

export type AnalysisProvider = 'META' | 'TIKTOK' | 'GOOGLE_ADS';
export type MediaType = 'VIDEO' | 'IMAGE' | 'UNKNOWN';

export const MIN_IMPRESSIONS_FOR_RATES = 1_000;
export const MIN_VIDEO_PLAYS = 100;
export const MIN_PEERS = 3;
export const WEAK_FACTOR = 0.75;
export const STRONG_FACTOR = 1.2;
export const MIN_CLICKS_FOR_LANDING = 100;
export const MIN_PURCHASES_FOR_STRONG = 5;
export const ANALYSIS_THRESHOLDS = { MIN_IMPRESSIONS_FOR_RATES, MIN_VIDEO_PLAYS, MIN_PEERS, WEAK_FACTOR, STRONG_FACTOR, MIN_CLICKS_FOR_LANDING, MIN_PURCHASES_FOR_STRONG } as const;

/** One day of an ad, with only the provider fields this analysis reads. */
export interface AdDayRow {
  adId: string;
  date: string;
  spend: number;
  impressions: number;
  clicks: number;
  frequency: number | null;
  conversions: number | null;
  conversionValue: number | null;
  providerMetrics: Record<string, unknown> | null;
}

/** An ad's totals over one window. Every counter is null when no day of the window reported it. */
export interface AdFacts {
  days: number;
  spend: number;
  impressions: number;
  clicks: number;
  frequency: number | null;
  linkClicks: number | null;
  landingPageViews: number | null;
  addToCart: number | null;
  initiateCheckout: number | null;
  purchases: number | null;
  purchaseValue: number | null;
  video: {
    plays: number | null;
    hookViews: number | null;
    holdViews: number | null;
    p25: number | null;
    p50: number | null;
    p75: number | null;
    p95: number | null;
    p100: number | null;
    avgWatchSecondsWeighted: { seconds: number; plays: number } | null;
  };
}

const number = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
};

/** Platform metrics are numbers, strings, `{value}` objects or lists of action rows. Lists are summed. */
export function metricTotal(value: unknown): number | null {
  const scalar = number(value);
  if (scalar !== null) return scalar;
  if (Array.isArray(value)) {
    let total = 0;
    let found = false;
    for (const item of value) {
      const parsed = metricTotal(item);
      if (parsed === null) continue;
      total += parsed;
      found = true;
    }
    return found ? total : null;
  }
  if (value && typeof value === 'object' && 'value' in value) return number((value as { value: unknown }).value);
  return null;
}

/** The value of the first action type present, in priority order. Null when none is present. */
export function actionValue(actions: unknown, types: readonly string[]): number | null {
  if (!Array.isArray(actions)) return null;
  for (const type of types) {
    const rows = actions.filter((a) => a && typeof a === 'object' && (a as { action_type?: unknown }).action_type === type);
    if (rows.length === 0) continue;
    const total = metricTotal(rows);
    if (total !== null) return total;
  }
  return null;
}

const ADD_TO_CART = ['omni_add_to_cart', 'offsite_conversion.fb_pixel_add_to_cart', 'add_to_cart'];
const CHECKOUT = ['omni_initiated_checkout', 'offsite_conversion.fb_pixel_initiate_checkout', 'initiate_checkout'];
const LANDING = ['landing_page_view'];
const THREE_SECOND_PLAYS = ['video_view'];

const add = (a: number | null, b: number | null) => (b === null ? a : (a ?? 0) + b);

function dayFacts(provider: AnalysisProvider, row: AdDayRow) {
  const pm = row.providerMetrics ?? {};
  const video = (pm.videoMetrics && typeof pm.videoMetrics === 'object' ? pm.videoMetrics : {}) as Record<string, unknown>;
  if (provider === 'META') {
    return {
      linkClicks: metricTotal(pm.outboundClicks) ?? actionValue(pm.actions, ['link_click']) ?? metricTotal(pm.inlineLinkClicks),
      landingPageViews: actionValue(pm.actions, LANDING),
      addToCart: actionValue(pm.actions, ADD_TO_CART),
      initiateCheckout: actionValue(pm.actions, CHECKOUT),
      plays: metricTotal(video.plays),
      hookViews: metricTotal(video.sec3) ?? actionValue(pm.actions, THREE_SECOND_PLAYS),
      holdViews: metricTotal(video.thruplay),
      p25: metricTotal(video.p25),
      p50: metricTotal(video.p50),
      p75: metricTotal(video.p75),
      p95: metricTotal(video.p95),
      p100: metricTotal(video.p100),
      avgWatch: metricTotal(video.avgTime),
    };
  }
  if (provider === 'TIKTOK') {
    return {
      linkClicks: null,
      landingPageViews: null,
      addToCart: null,
      initiateCheckout: null,
      plays: metricTotal(pm.videoPlayActions),
      hookViews: metricTotal(pm.videoWatched2s),
      holdViews: metricTotal(pm.videoWatched6s),
      p25: metricTotal(pm.videoViewsP25),
      p50: metricTotal(pm.videoViewsP50),
      p75: metricTotal(pm.videoViewsP75),
      p95: null,
      p100: metricTotal(pm.videoViewsP100),
      avgWatch: null,
    };
  }
  // Google Ads: no landing or cart fields. Video is views and watch quartiles per impression, stored by the sync as
  // `providerMetrics.video`. A quartile rate is turned into an implied count of impressions so days add up.
  const g = (pm.video && typeof pm.video === 'object' ? pm.video : {}) as Record<string, unknown>;
  const implied = (rate: unknown) => {
    const r = number(rate);
    return r === null || row.impressions <= 0 ? null : r * row.impressions;
  };
  return { linkClicks: null, landingPageViews: null, addToCart: null, initiateCheckout: null, plays: metricTotal(g.views), hookViews: null, holdViews: null, p25: implied(g.p25Rate), p50: implied(g.p50Rate), p75: implied(g.p75Rate), p95: null, p100: implied(g.p100Rate), avgWatch: null };
}

export function aggregateAdFacts(provider: AnalysisProvider, rows: AdDayRow[]): AdFacts {
  const facts: AdFacts = {
    days: rows.length,
    spend: 0,
    impressions: 0,
    clicks: 0,
    frequency: null,
    linkClicks: null,
    landingPageViews: null,
    addToCart: null,
    initiateCheckout: null,
    purchases: null,
    purchaseValue: null,
    video: { plays: null, hookViews: null, holdViews: null, p25: null, p50: null, p75: null, p95: null, p100: null, avgWatchSecondsWeighted: null },
  };
  let weightedFrequency = 0;
  let frequencyImpressions = 0;
  for (const row of rows) {
    facts.spend += row.spend;
    facts.impressions += row.impressions;
    facts.clicks += row.clicks;
    if (row.frequency !== null && row.impressions > 0) {
      weightedFrequency += row.frequency * row.impressions;
      frequencyImpressions += row.impressions;
    }
    facts.purchases = add(facts.purchases, row.conversions);
    const d = dayFacts(provider, row);
    facts.linkClicks = add(facts.linkClicks, d.linkClicks);
    facts.landingPageViews = add(facts.landingPageViews, d.landingPageViews);
    facts.addToCart = add(facts.addToCart, d.addToCart);
    facts.initiateCheckout = add(facts.initiateCheckout, d.initiateCheckout);
    facts.video.plays = add(facts.video.plays, d.plays);
    facts.video.hookViews = add(facts.video.hookViews, d.hookViews);
    facts.video.holdViews = add(facts.video.holdViews, d.holdViews);
    facts.video.p25 = add(facts.video.p25, d.p25);
    facts.video.p50 = add(facts.video.p50, d.p50);
    facts.video.p75 = add(facts.video.p75, d.p75);
    facts.video.p95 = add(facts.video.p95, d.p95);
    facts.video.p100 = add(facts.video.p100, d.p100);
    // Average watch time is per play, so a day counts in proportion to its plays.
    if (d.avgWatch !== null && d.plays !== null && d.plays > 0) {
      const w = facts.video.avgWatchSecondsWeighted ?? { seconds: 0, plays: 0 };
      w.seconds += d.avgWatch * d.plays;
      w.plays += d.plays;
      facts.video.avgWatchSecondsWeighted = w;
    }
  }
  facts.purchaseValue = totalSalesValue(rows);
  facts.frequency = frequencyImpressions > 0 ? weightedFrequency / frequencyImpressions : null;
  return facts;
}

export const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;
export const ratio = (part: number | null, whole: number | null) => (part === null || whole === null || whole <= 0 ? null : round(part / whole));
export const per = (spend: number, count: number | null) => (count === null || count <= 0 || spend <= 0 ? null : round(spend / count, 2));

export const VIDEO_DEFINITIONS: Record<AnalysisProvider, { hook: string | null; hold: string | null; hookSeconds: number | null; holdLabel: string | null; retentionBase: 'PLAYS' | 'IMPRESSIONS'; views?: string; retention?: string }> = {
  META: { hook: '3-second video plays divided by impressions', hold: 'ThruPlays (15 seconds, or the whole video if shorter) divided by 3-second video plays', hookSeconds: 3, holdLabel: 'ThruPlays', retentionBase: 'PLAYS' },
  TIKTOK: { hook: '2-second video views divided by impressions', hold: '6-second video views divided by 2-second video views', hookSeconds: 2, holdLabel: '6-second views', retentionBase: 'PLAYS' },
  GOOGLE_ADS: {
    hook: null,
    hold: null,
    hookSeconds: null,
    holdLabel: null,
    retentionBase: 'IMPRESSIONS',
    views: 'Video views as Google counts them (30 seconds, or the whole video if shorter, or an interaction), divided by impressions is the view rate',
    retention: 'Share of impressions where the viewer watched 25, 50, 75 and 100 percent (Google reports this per impression, not per view)',
  },
};

export type RetentionStage = 'START_TO_25' | 'P25_TO_50' | 'P50_TO_75' | 'P75_TO_95' | 'P95_TO_100';

export interface VideoAnalysis {
  state: 'KNOWN' | 'INSUFFICIENT_SAMPLE' | 'NO_VIDEO_DATA';
  /** Why a number is Unknown, in words. Null when nothing is missing. */
  reason: string | null;
  definitions: { hook: string | null; hold: string | null; views: string | null; retention: string | null } | null;
  /** What the retention shares are measured against: plays (Meta, TikTok) or impressions (Google Ads). */
  retentionBase: 'PLAYS' | 'IMPRESSIONS' | null;
  /** Plays for Meta and TikTok; video views for Google Ads. */
  plays: number | null;
  /** Google Ads only: video views divided by impressions. Null where the platform reports a hook rate instead. */
  viewRate: number | null;
  hook: { seconds: number | null; views: number | null; rate: number | null; costPerView: number | null };
  hold: { label: string | null; views: number | null; rate: number | null; costPerView: number | null };
  averageWatchSeconds: number | null;
  /** Share of plays that reached each point. Null for a point the platform does not report. */
  retention: { p25: number | null; p50: number | null; p75: number | null; p95: number | null; p100: number | null };
  completionRate: number | null;
  largestDrop: { stage: RetentionStage; rate: number } | null;
}

export function videoAnalysis(provider: AnalysisProvider, f: AdFacts): VideoAnalysis {
  const defs = VIDEO_DEFINITIONS[provider];
  const v = f.video;
  const base = { definitions: { hook: defs.hook, hold: defs.hold, views: defs.views ?? null, retention: defs.retention ?? (defs.retentionBase === 'PLAYS' ? 'Share of plays that reached each point of the video' : null) }, retentionBase: defs.retentionBase };
  const empty = (state: VideoAnalysis['state'], reason: string): VideoAnalysis => ({
    state, reason, ...base, plays: v.plays, viewRate: null,
    hook: { seconds: defs.hookSeconds, views: v.hookViews, rate: null, costPerView: null },
    hold: { label: defs.holdLabel, views: v.holdViews, rate: null, costPerView: null },
    averageWatchSeconds: null, retention: { p25: null, p50: null, p75: null, p95: null, p100: null }, completionRate: null, largestDrop: null,
  });
  if (v.plays === null && v.hookViews === null && v.p25 === null && v.p100 === null) return empty('NO_VIDEO_DATA', 'The platform reported no video metrics for this ad in the period.');
  if ((v.plays ?? 0) < MIN_VIDEO_PLAYS) return empty('INSUFFICIENT_SAMPLE', `Fewer than ${MIN_VIDEO_PLAYS} plays in the period, so the rates would be noise.`);

  const byImpressions = defs.retentionBase === 'IMPRESSIONS';
  // Meta and TikTok measure watch points against plays; Google measures them against impressions.
  const base0 = byImpressions ? f.impressions : v.plays;
  const points: Array<[RetentionStage, number | null, number | null]> = [
    ['START_TO_25', base0, v.p25], ['P25_TO_50', v.p25, v.p50], ['P50_TO_75', v.p50, v.p75], ['P75_TO_95', v.p75, v.p95], ['P95_TO_100', v.p95, v.p100],
  ];
  let largestDrop: VideoAnalysis['largestDrop'] = null;
  for (const [stage, from, to] of points) {
    // Against impressions the first step is mostly people who scrolled past, so it is not called a drop-off.
    if (byImpressions && stage === 'START_TO_25') continue;
    if (from === null || to === null || from <= 0) continue;
    const drop = round(1 - to / from);
    if (largestDrop === null || drop > largestDrop.rate) largestDrop = { stage, rate: drop };
  }
  const w = v.avgWatchSecondsWeighted;
  const googleReason = 'Google Ads does not report a 3-second view count, so hook rate and hold rate are Unknown. View rate and watch quartiles are shown instead.';
  return {
    state: 'KNOWN',
    reason: byImpressions ? googleReason : v.hookViews === null ? `The platform reported no ${defs.hookSeconds}-second view count for this ad, so hook and hold are Unknown.` : null,
    ...base,
    plays: v.plays,
    viewRate: byImpressions && f.impressions >= MIN_IMPRESSIONS_FOR_RATES ? ratio(v.plays, f.impressions) : null,
    hook: { seconds: defs.hookSeconds, views: v.hookViews, rate: f.impressions >= MIN_IMPRESSIONS_FOR_RATES ? ratio(v.hookViews, f.impressions) : null, costPerView: per(f.spend, v.hookViews) },
    hold: { label: defs.holdLabel, views: v.holdViews, rate: ratio(v.holdViews, v.hookViews), costPerView: per(f.spend, v.holdViews) },
    averageWatchSeconds: w && w.plays > 0 ? round(w.seconds / w.plays, 1) : null,
    retention: { p25: ratio(v.p25, base0), p50: ratio(v.p50, base0), p75: ratio(v.p75, base0), p95: ratio(v.p95, base0), p100: ratio(v.p100, base0) },
    completionRate: ratio(v.p100, base0),
    largestDrop,
  };
}

export interface FunnelStep { key: string; label: string; count: number | null; rateFromPrevious: number | null }

function funnelSteps(f: AdFacts): FunnelStep[] {
  const clicks = f.linkClicks ?? f.clicks;
  const steps: Array<[string, string, number | null]> = [
    ['impressions', 'Impressions', f.impressions],
    ['clicks', f.linkClicks === null ? 'Clicks' : 'Link clicks', clicks],
    ['landingPageViews', 'Landing page views', f.landingPageViews],
    ['addToCart', 'Add to cart', f.addToCart],
    ['initiateCheckout', 'Checkout started', f.initiateCheckout],
    ['purchases', 'Purchases (platform-reported)', f.purchases],
  ];
  const out: FunnelStep[] = [];
  let previous: number | null = null;
  for (const [key, label, count] of steps) {
    out.push({ key, label, count, rateFromPrevious: ratio(count, previous) });
    // A step the platform does not report is skipped, so the next known step is measured against the last known one.
    if (count !== null) previous = count;
  }
  return out;
}

export interface AnalysisAdInput {
  adId: string;
  provider: AnalysisProvider;
  name: string;
  status: string | null;
  format: string | null;
  currency: string | null;
  campaign: { id: string; name: string } | null;
  creative: { title: string | null; body: string | null; callToAction: string | null; imageUrl: string | null; thumbnailUrl: string | null; hasVideo: boolean } | null;
  current: AdFacts;
  previous: AdFacts;
}

export function mediaTypeOf(ad: Pick<AnalysisAdInput, 'format' | 'creative' | 'current'>): MediaType {
  if (ad.creative?.hasVideo || ad.format === 'VIDEO' || (ad.current.video.plays ?? 0) > 0) return 'VIDEO';
  if (ad.format && ad.format !== 'UNKNOWN') return 'IMAGE';
  return ad.creative ? 'IMAGE' : 'UNKNOWN';
}

export type DiagnosisCode = 'WEAK_HOOK' | 'GOOD_HOOK_POOR_HOLD' | 'WATCHED_BUT_NOT_CLICKING' | 'WEAK_CLICK' | 'CLICKS_NOT_REACHING_CART' | 'STRONG_ACROSS_FUNNEL';
export interface Diagnosis {
  code: DiagnosisCode;
  tone: 'GOOD' | 'WATCH';
  title: string;
  summary: string;
  evidence: Array<{ metric: string; value: number; benchmark: number; unit: 'RATE' | 'CURRENCY' }>;
}

interface Derived {
  ad: AnalysisAdInput;
  media: MediaType;
  video: VideoAnalysis | null;
  ctr: number | null;
  linkCtr: number | null;
  cartPerClick: number | null;
  costPerPurchase: number | null;
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length === 0 ? null : sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};
const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;

function derive(ad: AnalysisAdInput): Derived {
  const media = mediaTypeOf(ad);
  const f = ad.current;
  const clicks = f.linkClicks ?? f.clicks;
  return {
    ad,
    media,
    video: media === 'VIDEO' ? videoAnalysis(ad.provider, f) : null,
    ctr: f.impressions >= MIN_IMPRESSIONS_FOR_RATES ? ratio(f.clicks, f.impressions) : null,
    linkCtr: f.impressions >= MIN_IMPRESSIONS_FOR_RATES ? ratio(f.linkClicks, f.impressions) : null,
    cartPerClick: clicks >= MIN_CLICKS_FOR_LANDING ? ratio(f.addToCart, clicks) : null,
    costPerPurchase: f.purchases !== null && f.purchases >= MIN_PURCHASES_FOR_STRONG ? per(f.spend, f.purchases) : null,
  };
}

/** The click rate used for comparison: link clicks where the platform reports them, otherwise all clicks. */
const clickRate = (d: Derived) => d.linkCtr ?? d.ctr;

export interface PeerBenchmark {
  provider: AnalysisProvider;
  mediaType: MediaType;
  peers: number;
  hookRate: number | null;
  holdRate: number | null;
  clickRate: number | null;
  cartPerClick: number | null;
  costPerPurchase: number | null;
}

function benchmarkFor(group: Derived[]): PeerBenchmark {
  const pick = (get: (d: Derived) => number | null) => {
    const values = group.map(get).filter((v): v is number => v !== null);
    return values.length >= MIN_PEERS ? round(median(values)!) : null;
  };
  return {
    provider: group[0]!.ad.provider,
    mediaType: group[0]!.media,
    peers: group.length,
    hookRate: pick((d) => d.video?.hook.rate ?? null),
    holdRate: pick((d) => d.video?.hold.rate ?? null),
    clickRate: pick(clickRate),
    cartPerClick: pick((d) => d.cartPerClick),
    costPerPurchase: pick((d) => d.costPerPurchase),
  };
}

function diagnose(d: Derived, b: PeerBenchmark): Diagnosis[] {
  const out: Diagnosis[] = [];
  const hook = d.video?.hook.rate ?? null;
  const hold = d.video?.hold.rate ?? null;
  const click = clickRate(d);
  const weak = (value: number | null, bench: number | null) => value !== null && bench !== null && bench > 0 && value < bench * WEAK_FACTOR;
  const okay = (value: number | null, bench: number | null) => value !== null && bench !== null && value >= bench;
  const rate = (metric: string, value: number, benchmark: number) => ({ metric, value, benchmark, unit: 'RATE' as const });
  const video = d.media === 'VIDEO';

  if (video && weak(hook, b.hookRate)) {
    out.push({
      code: 'WEAK_HOOK', tone: 'WATCH', title: 'The first seconds are not stopping people',
      summary: `Only ${pct(hook!)} of impressions became ${d.video!.hook.seconds}-second views, against ${pct(b.hookRate!)} for this account’s typical ${d.ad.provider === 'META' ? 'Meta' : 'TikTok'} video. The opening is the part to change first.`,
      evidence: [rate('hookRate', hook!, b.hookRate!)],
    });
  }
  if (video && okay(hook, b.hookRate) && weak(hold, b.holdRate)) {
    out.push({
      code: 'GOOD_HOOK_POOR_HOLD', tone: 'WATCH', title: 'People start watching, then leave',
      summary: `The opening works (${pct(hook!)} hook rate), but only ${pct(hold!)} of those viewers kept watching (${d.video!.hold.label}), against ${pct(b.holdRate!)} typically.${d.video!.largestDrop ? ` The biggest drop is ${d.video!.largestDrop.stage.replace(/_/g, ' ').toLowerCase()} (${pct(d.video!.largestDrop.rate)} lost).` : ''}`,
      evidence: [rate('hookRate', hook!, b.hookRate!), rate('holdRate', hold!, b.holdRate!)],
    });
  }
  if (video && okay(hold, b.holdRate) && weak(click, b.clickRate)) {
    out.push({
      code: 'WATCHED_BUT_NOT_CLICKING', tone: 'WATCH', title: 'Watched, but few click',
      summary: `Viewers stay (${pct(hold!)} hold rate) but only ${pct(click!)} of impressions click, against ${pct(b.clickRate!)} typically. The offer or call to action may be unclear.`,
      evidence: [rate('holdRate', hold!, b.holdRate!), rate('clickRate', click!, b.clickRate!)],
    });
  }
  if (!video && weak(click, b.clickRate)) {
    out.push({
      code: 'WEAK_CLICK', tone: 'WATCH', title: 'The image is not earning clicks',
      summary: `Only ${pct(click!)} of impressions click, against ${pct(b.clickRate!)} for this account’s typical image ad.`,
      evidence: [rate('clickRate', click!, b.clickRate!)],
    });
  }
  if (okay(click, b.clickRate) && weak(d.cartPerClick, b.cartPerClick)) {
    out.push({
      code: 'CLICKS_NOT_REACHING_CART', tone: 'WATCH', title: 'Clicks arrive but do not reach the cart',
      summary: `${pct(click!)} click, which is fine, but only ${pct(d.cartPerClick!)} of clicks add to cart, against ${pct(b.cartPerClick!)} typically. Look at the landing page and what the ad promised.`,
      evidence: [rate('clickRate', click!, b.clickRate!), rate('addToCartPerClick', d.cartPerClick!, b.cartPerClick!)],
    });
  }
  const strongHook = !video || (hook !== null && b.hookRate !== null && hook >= b.hookRate * STRONG_FACTOR);
  if (strongHook && okay(click, b.clickRate) && d.costPerPurchase !== null && b.costPerPurchase !== null && d.costPerPurchase <= b.costPerPurchase) {
    out.push({
      code: 'STRONG_ACROSS_FUNNEL', tone: 'GOOD', title: 'Working at every step, a candidate to scale',
      summary: `${video ? `Hook ${pct(hook!)} (typical ${pct(b.hookRate!)}), ` : ''}click rate ${pct(click!)} (typical ${pct(b.clickRate!)}) and ${d.costPerPurchase} per platform-reported purchase (typical ${b.costPerPurchase}). Check the Shopify result before adding budget.`,
      evidence: [...(video ? [rate('hookRate', hook!, b.hookRate!)] : []), rate('clickRate', click!, b.clickRate!), { metric: 'costPerPurchase', value: d.costPerPurchase, benchmark: b.costPerPurchase, unit: 'CURRENCY' as const }],
    });
  }
  return out;
}

const change = (current: number | null, previous: number | null) => (current === null || previous === null ? null : round(current - previous));

export function analyseCreatives(ads: AnalysisAdInput[]) {
  const derived = ads.map(derive);
  // Comparable ads: same platform and media type, enough impressions to have a rate at all.
  const groups = new Map<string, Derived[]>();
  for (const d of derived) {
    if (d.media === 'UNKNOWN' || d.ad.current.impressions < MIN_IMPRESSIONS_FOR_RATES) continue;
    const key = `${d.ad.provider}:${d.media}`;
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  const benchmarks = new Map([...groups].map(([key, group]) => [key, benchmarkFor(group)]));

  const items = derived.map((d) => {
    const f = d.ad.current;
    const bench = benchmarks.get(`${d.ad.provider}:${d.media}`) ?? null;
    const previous = derive({ ...d.ad, current: d.ad.previous });
    const enough = f.impressions >= MIN_IMPRESSIONS_FOR_RATES;
    const diagnosisState = !enough ? 'INSUFFICIENT_SAMPLE' : bench && bench.peers >= MIN_PEERS ? 'READY' : 'NEEDS_PEERS';
    return {
      adId: d.ad.adId,
      provider: d.ad.provider,
      name: d.ad.name,
      status: d.ad.status,
      format: d.ad.format,
      mediaType: d.media,
      campaign: d.ad.campaign,
      creative: d.ad.creative,
      currency: d.ad.currency,
      delivery: { spend: round(f.spend, 2), impressions: f.impressions, frequency: f.frequency === null ? null : round(f.frequency, 2), cpm: per(f.spend, f.impressions === 0 ? null : f.impressions / 1000) },
      clicks: { clicks: f.clicks, linkClicks: f.linkClicks, ctr: d.ctr, linkCtr: d.linkCtr, cpc: per(f.spend, f.linkClicks ?? f.clicks) },
      video: d.video,
      funnel: funnelSteps(f),
      results: {
        label: 'Reported by the ad platform, not Shopify',
        purchases: f.purchases,
        purchaseValue: f.purchaseValue === null ? null : round(f.purchaseValue, 2),
        roas: f.purchaseValue !== null && f.spend > 0 ? round(f.purchaseValue / f.spend, 2) : null,
        costPerPurchase: per(f.spend, f.purchases),
      },
      change: {
        label: 'Against the period right before',
        hookRatePoints: change(d.video?.hook.rate ?? null, previous.video?.hook.rate ?? null),
        holdRatePoints: change(d.video?.hold.rate ?? null, previous.video?.hold.rate ?? null),
        clickRatePoints: change(clickRate(d), clickRate(previous)),
        spend: round(f.spend - d.ad.previous.spend, 2),
      },
      diagnosis: { state: diagnosisState as 'READY' | 'NEEDS_PEERS' | 'INSUFFICIENT_SAMPLE', items: diagnosisState === 'READY' && bench ? diagnose(d, bench) : [] },
    };
  });
  items.sort((a, b) => b.delivery.spend - a.delivery.spend || a.adId.localeCompare(b.adId));
  return { items, benchmarks: [...benchmarks.values()] };
}
