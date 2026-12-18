/**
 * Storefront funnel, sessions and first-party attribution reads (AHM-236, 06b.2). Pure.
 *
 * These are Metrico Pixel observations, not provider attribution and not Shopify truth. Shopify orders are the truth for
 * purchases; the funnel's purchase stage counts only sessions linked to a genuine (non-test, non-cancelled) order, and
 * the reconciliation says exactly how that relates to the Shopify order count.
 *
 * No personal data leaves here: no visitor id, browser session id, checkout token, click id or full URL. URLs are
 * reduced to a path with token-like segments masked, referrers to a host, click ids to which kind was present.
 */

export const STOREFRONT_CONTRACT_VERSION = '1';
export const SESSION_PAGE_MAX = 100;

export interface FunnelRow {
  day: string;
  channel: string | null;
  provider: string | null;
  paid: boolean | null;
  sessions: number;
  productViewSessions: number;
  addToCartSessions: number;
  cartViewSessions: number;
  checkoutStartedSessions: number;
  checkoutCompletedSessions: number;
  purchaseSessions: number;
  purchaseOrders: number;
}

export interface FunnelStages {
  sessions: number;
  productViewSessions: number;
  addToCartSessions: number;
  cartViewSessions: number;
  checkoutStartedSessions: number;
  checkoutCompletedSessions: number;
  /** Sessions linked to a genuine Shopify order. */
  purchaseSessions: number;
}

export interface FunnelRates {
  /** Each is a share of the stage before it, or null when that stage is empty. */
  viewToCart: number | null;
  cartToCheckout: number | null;
  checkoutToPurchase: number | null;
  sessionToPurchase: number | null;
  /** Checkouts that did not reach a linked purchase. Null with no checkouts. */
  checkoutDropOff: number | null;
}

const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;
const rate = (part: number, whole: number) => (whole > 0 ? round(part / whole) : null);

export function emptyStages(): FunnelStages {
  return { sessions: 0, productViewSessions: 0, addToCartSessions: 0, cartViewSessions: 0, checkoutStartedSessions: 0, checkoutCompletedSessions: 0, purchaseSessions: 0 };
}

const STAGE_KEYS = ['sessions', 'productViewSessions', 'addToCartSessions', 'cartViewSessions', 'checkoutStartedSessions', 'checkoutCompletedSessions', 'purchaseSessions'] as const satisfies ReadonlyArray<keyof FunnelStages>;

/** Adds a row's stage counts into a target. Only the stage fields are touched, so a target with a label or key is safe. */
export function addStages<T extends FunnelStages>(into: T, row: FunnelStages): T {
  for (const key of STAGE_KEYS) into[key] += row[key];
  return into;
}

export function funnelRates(s: FunnelStages): FunnelRates {
  return {
    viewToCart: rate(s.addToCartSessions, s.productViewSessions),
    cartToCheckout: rate(s.checkoutStartedSessions, s.addToCartSessions),
    checkoutToPurchase: rate(s.purchaseSessions, s.checkoutStartedSessions),
    sessionToPurchase: rate(s.purchaseSessions, s.sessions),
    checkoutDropOff: s.checkoutStartedSessions > 0 ? round(1 - Math.min(1, s.purchaseSessions / s.checkoutStartedSessions)) : null,
  };
}

export interface SourceLabel {
  key: string;
  label: string;
  channel: string | null;
  provider: string | null;
  paid: boolean | null;
}

const CHANNEL_LABELS: Record<string, string> = {
  PAID_SOCIAL: 'Paid social',
  PAID_SEARCH: 'Paid search',
  ORGANIC_SEARCH: 'Organic search',
  ORGANIC_SOCIAL: 'Organic social',
  EMAIL: 'Email',
  AFFILIATE: 'Affiliate',
  REFERRAL: 'Referral',
  DIRECT: 'Direct',
  OTHER: 'Other',
  UNKNOWN: 'Unknown',
};
const PROVIDER_NAMES: Record<string, string> = { META: 'Meta', INSTAGRAM: 'Instagram', TIKTOK: 'TikTok', GOOGLE: 'Google', GOOGLE_ADS: 'Google Ads (Beta)' };

/** A stable key and a plain label for a touch's acquisition. Paid Google is always "Google Ads (Beta)". */
export function sourceOf(channel: string | null, provider: string | null, paid: boolean | null): SourceLabel {
  const ch = channel ?? 'UNKNOWN';
  const key = `${ch}|${provider ?? ''}|${paid === null ? '' : paid ? 'paid' : 'organic'}`;
  let label: string;
  if (paid && provider === 'GOOGLE') label = 'Google Ads (Beta)';
  else if (paid && provider) label = `${PROVIDER_NAMES[provider] ?? provider} ads`;
  else if (provider && (ch === 'ORGANIC_SEARCH' || ch === 'ORGANIC_SOCIAL' || ch === 'REFERRAL')) label = `${CHANNEL_LABELS[ch]} (${PROVIDER_NAMES[provider] ?? provider})`;
  else label = CHANNEL_LABELS[ch] ?? ch;
  return { key, label, channel, provider, paid };
}

/** Below this many sessions a device's rates are Unknown (null), never a rate from a handful of visits. */
export const MIN_DEVICE_SESSIONS = 20;
const NO_RATES: FunnelRates = { viewToCart: null, cartToCheckout: null, checkoutToPurchase: null, sessionToPurchase: null, checkoutDropOff: null };
const DEVICE_LABELS: Record<string, string> = { DESKTOP: 'Desktop', MOBILE: 'Mobile', TABLET: 'Tablet', UNKNOWN: 'Unknown device' };

export interface DeviceFunnelRow extends FunnelStages {
  device: string | null;
}

/** The funnel per device class. Sessions from before device capture began (no class) are counted apart, never as a device. */
export function buildByDevice(rows: DeviceFunnelRow[]) {
  const items = rows
    .filter((r) => r.device !== null)
    .map((r) => ({ key: r.device as string, label: DEVICE_LABELS[r.device as string] ?? (r.device as string), ...r }))
    .map(({ device: _device, ...r }) => ({ ...r, rates: r.sessions >= MIN_DEVICE_SESSIONS ? funnelRates(r) : NO_RATES }))
    .sort((a, b) => b.sessions - a.sessions);
  const notCaptured = rows.filter((r) => r.device === null).reduce((sum, r) => sum + r.sessions, 0);
  return { items, notCaptured, minSessions: MIN_DEVICE_SESSIONS };
}

export interface VisitStats {
  sessions: number;
  /** Share (0-1) of sessions that viewed one page or none. Null with no sessions. */
  onePageShare: number | null;
  avgMinutesPerVisit: number | null;
  avgPagesPerVisit: number | null;
}

export function visitsOf(raw: { sessions: number; onePage: number; avgSeconds: number | null; avgPages: number | null }): VisitStats {
  if (raw.sessions === 0) return { sessions: 0, onePageShare: null, avgMinutesPerVisit: null, avgPagesPerVisit: null };
  return {
    sessions: raw.sessions,
    onePageShare: round(raw.onePage / raw.sessions),
    avgMinutesPerVisit: raw.avgSeconds === null ? null : round(raw.avgSeconds / 60, 2),
    avgPagesPerVisit: raw.avgPages === null ? null : round(raw.avgPages, 2),
  };
}

export interface FunnelSourceGroup extends SourceLabel, FunnelStages {
  rates: FunnelRates;
}

export interface FunnelDay extends FunnelStages {
  date: string;
  rates: FunnelRates;
}

export function buildFunnel(rows: FunnelRow[], days: string[]) {
  const total = emptyStages();
  const byDay = new Map<string, FunnelStages>(days.map((d) => [d, emptyStages()]));
  const bySource = new Map<string, FunnelSourceGroup>();
  for (const row of rows) {
    addStages(total, row);
    addStages(byDay.get(row.day) ?? byDay.set(row.day, emptyStages()).get(row.day)!, row);
    const source = sourceOf(row.channel, row.provider, row.paid);
    const group = bySource.get(source.key) ?? { ...source, ...emptyStages(), rates: funnelRates(emptyStages()) };
    addStages(group, row);
    bySource.set(source.key, group);
  }
  return {
    totals: { ...total, rates: funnelRates(total) },
    byDay: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, stages]): FunnelDay => ({ date, ...stages, rates: funnelRates(stages) })),
    bySource: [...bySource.values()].map((g) => ({ ...g, rates: funnelRates(g) })).sort((a, b) => b.sessions - a.sessions || a.label.localeCompare(b.label)),
  };
}

export interface PurchaseReconciliation {
  shopifyOrders: number;
  ordersWithSession: number;
  ordersWithoutSession: number;
  funnelPurchases: number;
  /** Funnel purchases minus Shopify orders that have a linked session: sessions and orders sit on different sides of a day boundary. */
  boundaryDifference: number;
  coverage: number | null;
  explanation: string;
}

/**
 * How the funnel's purchase stage relates to the Shopify order count for the same period. Every Shopify order either has a
 * linked pixel session or does not; the ones without are not in the funnel (permission not given, blocked, other sales
 * channels, or placed before the pixel was installed). Whatever remains is a day-boundary effect.
 */
export function reconcilePurchases(input: { shopifyOrders: number; ordersWithSession: number; funnelPurchases: number }): PurchaseReconciliation {
  const ordersWithoutSession = input.shopifyOrders - input.ordersWithSession;
  const boundaryDifference = input.funnelPurchases - input.ordersWithSession;
  return {
    shopifyOrders: input.shopifyOrders,
    ordersWithSession: input.ordersWithSession,
    ordersWithoutSession,
    funnelPurchases: input.funnelPurchases,
    boundaryDifference,
    coverage: rate(input.ordersWithSession, input.shopifyOrders),
    explanation:
      'The funnel counts purchases only from sessions the pixel linked to a genuine Shopify order. Shopify orders without a linked session (no permission to measure, blocked, another sales channel, or placed before the pixel) are in Shopify but not in the funnel. A small difference at the edges of the period is sessions and orders falling on different days.',
  };
}

const TOKEN_SEGMENT = /^(?:[0-9a-f]{16,}|[A-Za-z0-9_-]{20,}|\d{9,})$/;
const SENSITIVE_ROOTS = new Set(['checkouts', 'orders', 'account', 'customers', 'a', 'cn', 'tools']);

/** A URL reduced to its path: no query, no fragment, token-like segments masked. Null when it is not a usable URL. */
export function safePath(url: string | null | undefined): string | null {
  if (!url) return null;
  let pathname: string;
  try {
    pathname = new URL(url, 'https://placeholder.invalid').pathname;
  } catch {
    return null;
  }
  const segments = pathname.split('/').filter(Boolean);
  let sensitive = false;
  const masked = segments.map((segment) => {
    const lower = segment.toLowerCase();
    if (SENSITIVE_ROOTS.has(lower)) {
      sensitive = true;
      return lower;
    }
    return sensitive || TOKEN_SEGMENT.test(segment) ? ':id' : segment;
  });
  return `/${masked.join('/')}`.slice(0, 200);
}

/** A referrer reduced to its host. */
export function safeHost(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.slice(0, 120) || null;
  } catch {
    return null;
  }
}

export type ClickKind = 'META' | 'GOOGLE' | 'TIKTOK';

export interface RawTouch {
  ordinal: number;
  eventAt: Date;
  acquisitionChannel: string | null;
  acquisitionProvider: string | null;
  acquisitionPaid: boolean | null;
  acquisitionBasis: string | null;
  landingPageUrl: string | null;
  referrerUrl: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  metaClickId: string | null;
  googleClickId: string | null;
  googleBraidedClickId: string | null;
  googleWebBraidedClickId: string | null;
  tiktokClickId: string | null;
  metaCampaignExternalId: string | null;
  metaAdSetExternalId: string | null;
  metaAdExternalId: string | null;
  tiktokCampaignExternalId: string | null;
  tiktokAdGroupExternalId: string | null;
  tiktokAdExternalId: string | null;
}

export function toSafeTouch(touch: RawTouch) {
  const clickIdKinds: ClickKind[] = [];
  if (touch.metaClickId) clickIdKinds.push('META');
  if (touch.googleClickId || touch.googleBraidedClickId || touch.googleWebBraidedClickId) clickIdKinds.push('GOOGLE');
  if (touch.tiktokClickId) clickIdKinds.push('TIKTOK');
  return {
    ordinal: touch.ordinal,
    at: touch.eventAt.toISOString(),
    source: sourceOf(touch.acquisitionChannel, touch.acquisitionProvider, touch.acquisitionPaid),
    basis: touch.acquisitionBasis,
    utm: { source: touch.utmSource, medium: touch.utmMedium, campaign: touch.utmCampaign },
    landingPath: safePath(touch.landingPageUrl),
    referrerHost: safeHost(touch.referrerUrl),
    clickIdKinds,
    campaignExternalId: touch.metaCampaignExternalId ?? touch.tiktokCampaignExternalId,
    adGroupExternalId: touch.metaAdSetExternalId ?? touch.tiktokAdGroupExternalId,
    adExternalId: touch.metaAdExternalId ?? touch.tiktokAdExternalId,
  };
}

export interface RawSession {
  id: string;
  deviceClass?: string | null;
  startedAt: Date;
  endedAt: Date;
  eventCount: number;
  pageViewCount: number;
  productViewCount: number;
  collectionViewCount: number;
  searchCount: number;
  addToCartCount: number;
  cartViewCount: number;
  checkoutProgressCount: number;
  checkoutStartedAt: Date | null;
  checkoutCompletedAt: Date | null;
  orderId: string | null;
  orderLinkStatus: string;
  landingPageUrl: string | null;
  initialReferrerUrl: string | null;
  dataQualityFlags: string[];
  touches: RawTouch[];
}

/** One session as the API shows it. A closed list of fields: nothing else is ever copied from the row. */
export function toSafeSession(session: RawSession) {
  const touches = session.touches.map(toSafeTouch);
  const first = touches[0] ?? null;
  return {
    id: session.id,
    startedAt: session.startedAt.toISOString(),
    endedAt: session.endedAt.toISOString(),
    durationSeconds: Math.max(0, Math.round((session.endedAt.getTime() - session.startedAt.getTime()) / 1000)),
    source: first?.source ?? sourceOf(null, null, null),
    landingPath: safePath(session.landingPageUrl) ?? first?.landingPath ?? null,
    referrerHost: safeHost(session.initialReferrerUrl) ?? first?.referrerHost ?? null,
    device: session.deviceClass ? { state: 'CAPTURED' as const, class: session.deviceClass } : { state: 'NOT_CAPTURED' as const, reason: 'This session started before the device class was recorded.' },
    counts: {
      events: session.eventCount,
      pageViews: session.pageViewCount,
      productViews: session.productViewCount,
      collectionViews: session.collectionViewCount,
      searches: session.searchCount,
      addToCart: session.addToCartCount,
      cartViews: session.cartViewCount,
      checkoutSteps: session.checkoutProgressCount,
    },
    stages: {
      productView: session.productViewCount > 0,
      addToCart: session.addToCartCount > 0,
      checkoutStarted: session.checkoutStartedAt !== null,
      checkoutCompleted: session.checkoutCompletedAt !== null,
    },
    purchase: { linked: session.orderLinkStatus === 'LINKED' && session.orderId !== null, orderId: session.orderLinkStatus === 'LINKED' ? session.orderId : null },
    touchCount: touches.length,
    dataQualityFlags: session.dataQualityFlags,
    touches,
  };
}

export interface RawTimelineEvent {
  eventName: string;
  eventAt: Date;
  pageUrl: string | null;
  productExternalId: string | null;
  collectionExternalId: string | null;
  quantity: number | null;
}

export function toSafeTimeline(events: RawTimelineEvent[]) {
  return events.map((e) => ({ event: e.eventName, at: e.eventAt.toISOString(), path: safePath(e.pageUrl), productExternalId: e.productExternalId, collectionExternalId: e.collectionExternalId, quantity: e.quantity }));
}

export interface AttributionRow {
  channel: string | null;
  provider: string | null;
  paid: boolean | null;
  state: 'ATTRIBUTED' | 'DIRECT_ONLY' | 'NO_TOUCHES';
  orders: number;
  revenue: number;
}

export function buildAttributionSources(rows: AttributionRow[], totalOrders: number) {
  const groups = new Map<string, ReturnType<typeof sourceOf> & { orders: number; revenue: number }>();
  for (const row of rows) {
    if (row.state === 'NO_TOUCHES') continue;
    const source = sourceOf(row.channel, row.provider, row.paid);
    const group = groups.get(source.key) ?? { ...source, orders: 0, revenue: 0 };
    group.orders += row.orders;
    group.revenue += row.revenue;
    groups.set(source.key, group);
  }
  return [...groups.values()]
    .map((g) => ({ ...g, revenue: Math.round(g.revenue * 100) / 100, share: rate(g.orders, totalOrders) }))
    .sort((a, b) => b.orders - a.orders || a.label.localeCompare(b.label));
}

export const STOREFRONT_NOTES = [
  'Observed by the Metrico Pixel: sessions, funnel stages and first-party attribution. Not provider attribution and not a causal claim.',
  'Purchases are Shopify truth. The funnel counts a purchase only when the session is linked to a genuine Shopify order.',
  'Device is not recorded by the pixel, so device breakdowns are not available rather than zero.',
  'No personal data is returned: no visitor id, browser session id, checkout token, click id or full URL.',
];
