import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { adsService, type AdsService } from '../ads/index.js';
import { moneyService } from '../business-performance/index.js';
import { billingService } from '../billing/index.js';
import {
  SESSION_PAGE_MAX,
  STOREFRONT_CONTRACT_VERSION,
  STOREFRONT_NOTES,
  buildAttributionSources,
  buildByDevice,
  buildFunnel,
  funnelRates,
  visitsOf,
  reconcilePurchases,
  toSafeSession,
  toSafeTimeline,
} from './storefront.model.js';
import { StorefrontRepository } from './storefront.repository.js';
import { FUNNEL_CHAIN_CONFIG } from './funnel-chain.js';
import { channelTable, funnelLeaks, unfinishedCheckouts } from './funnel-leaks.js';
import { loadCampaignChains } from './funnel-chain.source.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const rangeShape = { from: date.optional(), to: date.optional() };
/** Rows in the top campaigns list. The totals beside it cover every campaign. */
const TOP_UTM_CAMPAIGNS = 10;
const together = (v: { from?: string; to?: string }) => Boolean(v.from) === Boolean(v.to);
const togetherMessage = { message: 'from and to must be provided together' };

export const funnelQuerySchema = z
  .object({
    ...rangeShape,
    days: z.coerce.number().int().min(1).max(365).default(30),
    /** End the period yesterday: today's sessions have not had time to reach a purchase. Ignored when `to` is given. */
    excludeToday: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  })
  .refine(together, togetherMessage);
export const attributionQuerySchema = z.object({ ...rangeShape, days: z.coerce.number().int().min(1).max(365).default(30), pathLimit: z.coerce.number().int().min(1).max(50).default(10) }).refine(together, togetherMessage);
export const sessionListQuerySchema = z
  .object({
    ...rangeShape,
    days: z.coerce.number().int().min(1).max(90).default(7),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(SESSION_PAGE_MAX).default(25),
    channel: z.enum(['PAID_SOCIAL', 'PAID_SEARCH', 'ORGANIC_SEARCH', 'ORGANIC_SOCIAL', 'EMAIL', 'AFFILIATE', 'REFERRAL', 'DIRECT', 'OTHER', 'UNKNOWN']).optional(),
    provider: z.enum(['META', 'GOOGLE', 'TIKTOK', 'INSTAGRAM']).optional(),
    checkoutCompleted: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
    purchased: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  })
  .refine(together, togetherMessage);
export const sessionParamsSchema = z.object({ id: z.string().uuid() });
export type FunnelQuery = z.input<typeof funnelQuerySchema>;
export type AttributionQuery = z.input<typeof attributionQuerySchema>;
export type SessionListQuery = z.input<typeof sessionListQuerySchema>;

/** Touch paths are a Pro feature (advanced attribution). Anything but a plan refusal is a real failure and is rethrown. */
async function planAllowsPaths(storeId: string): Promise<boolean> {
  try {
    await billingService.requireEntitlement(storeId, 'ADVANCED_ATTRIBUTION');
    return true;
  } catch (error) {
    if (error instanceof AppError && error.code === 'PLAN_UPGRADE_REQUIRED') return false;
    throw error;
  }
}

/** Average order value for the dates from the Money statement (the same figure Home shows). Unknown (null) when it cannot be read. */
async function moneyAov(storeId: string, from: string, to: string): Promise<number | null> {
  try {
    const statement = await moneyService.read(storeId, { from, to, days: 30, groupBy: 'month', compare: false });
    const revenue = statement.total.revenue.netRevenue.amount;
    return revenue !== null && statement.total.orders > 0 ? Math.round((revenue / statement.total.orders) * 100) / 100 : null;
  } catch {
    return null;
  }
}

export class StorefrontService {
  constructor(
    private readonly repository: Pick<StorefrontRepository, 'storeSettings' | 'funnelRows' | 'deviceFunnelRows' | 'visitStats' | 'utmCampaigns' | 'orderLinkage' | 'listSessions' | 'getSession' | 'getTimeline' | 'attributionRows' | 'attributionCoverage' | 'attributionPaths'> = new StorefrontRepository(),
    private readonly ads: Pick<AdsService, 'overview'> = adsService,
    private readonly now: () => Date = () => new Date(),
    private readonly canSeePaths: (storeId: string) => Promise<boolean> = planAllowsPaths,
    private readonly averageOrderValue: (storeId: string, from: string, to: string) => Promise<number | null> = moneyAov,
  ) {}

  private async window(storeId: string, query: { from?: string; to?: string; days: number; excludeToday?: boolean }) {
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    const to = query.to ?? (query.excludeToday ? addDateDays(today, -1) : today);
    const from = query.from ?? addDateDays(to, -(query.days - 1));
    if (from > to) throw new AppError('from must be on or before to', 400, 'STOREFRONT_BAD_RANGE');
    const days: string[] = [];
    for (let d = from; d <= to; d = addDateDays(d, 1)) days.push(d);
    if (days.length > 366) throw new AppError('The range can be at most 366 days', 400, 'STOREFRONT_BAD_RANGE');
    return { store, from, to, days, window: dateWindow(from, to, store.ianaTimezone) };
  }

  /**
   * The storefront funnel by day, by source and by device, with the purchase stage reconciled to Shopify orders for the same
   * period, plus visit behaviour and the previous period's headline so the change can be shown. Sessions from before the
   * device class was recorded are counted apart, never split or guessed.
   */
  async funnel(storeId: string, rawQuery: FunnelQuery) {
    const query = funnelQuerySchema.parse(rawQuery);
    const { store, from, to, days, window } = await this.window(storeId, query);
    const prevTo = addDateDays(from, -1);
    const prevFrom = addDateDays(prevTo, -(days.length - 1));
    const prevWindow = dateWindow(prevFrom, prevTo, store.ianaTimezone);
    const [rows, linkage, deviceRows, visits, previousVisits, previousRows, utm] = await Promise.all([
      this.repository.funnelRows(storeId, window.instantFrom, window.instantTo, store.ianaTimezone),
      this.repository.orderLinkage(storeId, window.instantFrom, window.instantTo),
      this.repository.deviceFunnelRows(storeId, window.instantFrom, window.instantTo),
      this.repository.visitStats(storeId, window.instantFrom, window.instantTo),
      this.repository.visitStats(storeId, prevWindow.instantFrom, prevWindow.instantTo),
      this.repository.funnelRows(storeId, prevWindow.instantFrom, prevWindow.instantTo, store.ianaTimezone),
      this.repository.utmCampaigns(storeId, window.instantFrom, window.instantTo, TOP_UTM_CAMPAIGNS),
    ]);
    const funnel = buildFunnel(rows, days);
    const previousTotals = buildFunnel(previousRows, []).totals;
    const byDevice = buildByDevice(deviceRows);
    return {
      contractVersion: STOREFRONT_CONTRACT_VERSION,
      range: { from, to, timezone: store.ianaTimezone, days: days.length },
      ...funnel,
      totals: {
        ...funnel.totals,
        // Null when the previous period had no sessions: a change from nothing is unknown, not a percentage.
        previous: previousTotals.sessions > 0 ? { range: { from: prevFrom, to: prevTo }, sessions: previousTotals.sessions, purchaseSessions: previousTotals.purchaseSessions, rates: funnelRates(previousTotals) } : null,
      },
      byDevice:
        byDevice.items.length > 0
          ? { state: 'CAPTURED' as const, ...byDevice }
          : { state: 'NOT_CAPTURED' as const, reason: 'No session in this period has a recorded device class yet.', notCaptured: byDevice.notCaptured },
      visits: { ...visitsOf(visits), previous: previousVisits.sessions > 0 ? visitsOf(previousVisits) : null },
      // The merchant's own utm_campaign tags. A visit without one is counted in totalSessions only (AHM-320).
      utmCampaigns: { ...utm, totalSessions: funnel.totals.sessions },
      purchases: reconcilePurchases({ ...linkage, funnelPurchases: rows.reduce((s, r) => s + r.purchaseOrders, 0) }),
      notes: STOREFRONT_NOTES,
    };
  }

  /** Where orders are lost, what unfinished checkouts were worth, and the channel-by-step table (AHM-307). */
  async leaks(storeId: string, rawQuery: FunnelQuery) {
    const query = funnelQuerySchema.parse(rawQuery);
    const { store, from, to, days, window } = await this.window(storeId, query);
    const prevTo = addDateDays(from, -1);
    const prevFrom = addDateDays(prevTo, -(days.length - 1));
    const prevDays: string[] = [];
    for (let d = prevFrom; d <= prevTo; d = addDateDays(d, 1)) prevDays.push(d);
    const prevWindow = dateWindow(prevFrom, prevTo, store.ianaTimezone);
    const [rows, previousRows, aov] = await Promise.all([
      this.repository.funnelRows(storeId, window.instantFrom, window.instantTo, store.ianaTimezone),
      this.repository.funnelRows(storeId, prevWindow.instantFrom, prevWindow.instantTo, store.ianaTimezone),
      this.averageOrderValue(storeId, from, to),
    ]);
    const leaks = funnelLeaks(rows, previousRows, days, prevDays);
    return {
      contractVersion: STOREFRONT_CONTRACT_VERSION,
      range: { from, to, timezone: store.ianaTimezone, days: days.length },
      previousRange: { from: prevFrom, to: prevTo },
      leaks: leaks.ranked,
      hiddenForTooFewVisits: leaks.hiddenForTooFewVisits,
      minStepVisits: leaks.minStepVisits,
      unfinishedCheckouts: unfinishedCheckouts(leaks.totals, leaks.previousTotals, aov),
      channels: channelTable(rows, days),
      byCollection: { state: 'NOT_CAPTURED' as const, reason: 'The pixel does not record which collection a visitor came through, so there is no collection view.' },
      notes: ['Orders lost = how many more orders the source would have made at the store’s own average rate for that step. Rows under the visit minimum are never ranked.'],
    };
  }

  /**
   * Each campaign's chain from ad to purchase with the first broken stage named (AHM-260). Campaigns without enough sessions, or a
   * store whose paid sessions mostly carry no campaign id, get no chain: the read says how much of the paid traffic could be joined.
   */
  async campaignChains(storeId: string) {
    const loaded = await loadCampaignChains(storeId, this.now());
    if (!loaded) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const { read } = loaded;
    return {
      contractVersion: STOREFRONT_CONTRACT_VERSION,
      ...read,
      state: read.chains.length > 0 ? ('READY' as const) : read.linkedShare === null ? ('NO_PAID_SESSIONS' as const) : read.linkedShare < FUNNEL_CHAIN_CONFIG.minLinkedShare ? ('TOO_FEW_LINKED' as const) : ('NOT_ENOUGH_SESSIONS' as const),
      notes: ['A stage is broken when its rate is under 60% of your other campaigns at the same stage. Only the first broken stage is named.', 'Purchase here means the pixel saw checkout complete.'],
    };
  }

  async sessions(storeId: string, rawQuery: SessionListQuery) {
    const query = sessionListQuerySchema.parse(rawQuery);
    const { from, to, window } = await this.window(storeId, query);
    const result = await this.repository.listSessions(storeId, {
      from: window.instantFrom, to: window.instantTo, channel: query.channel, provider: query.provider,
      checkoutCompleted: query.checkoutCompleted, purchased: query.purchased, page: query.page, limit: query.limit,
    });
    return {
      contractVersion: STOREFRONT_CONTRACT_VERSION,
      range: { from, to },
      items: result.items.map((s) => {
        const { touches: _touches, ...summary } = toSafeSession(s);
        return summary;
      }),
      pagination: { page: query.page, limit: query.limit, total: result.total },
      notes: STOREFRONT_NOTES,
    };
  }

  async session(storeId: string, sessionId: string) {
    const raw = await this.repository.getSession(storeId, sessionId);
    if (!raw) throw new AppError('Storefront session not found', 404, 'STOREFRONT_SESSION_NOT_FOUND');
    const events = await this.repository.getTimeline(storeId, raw.browserSessionId);
    return { contractVersion: STOREFRONT_CONTRACT_VERSION, ...toSafeSession(raw), timeline: toSafeTimeline(events), notes: STOREFRONT_NOTES };
  }

  /**
   * Orders by first-party source and path from the attribution evidence (AHM-193), next to what each ad platform reports
   * for itself. The two are kept apart and labelled: platform numbers are the platform's own counting, not Shopify orders.
   */
  async attribution(storeId: string, rawQuery: AttributionQuery) {
    const query = attributionQuerySchema.parse(rawQuery);
    const { store, from, to, window } = await this.window(storeId, query);
    const showPaths = await this.canSeePaths(storeId);
    const [rows, coverage, paths, adsOverview] = await Promise.all([
      this.repository.attributionRows(storeId, window.instantFrom, window.instantTo, store.currencyCode),
      this.repository.attributionCoverage(storeId, window.instantFrom, window.instantTo, store.currencyCode),
      showPaths ? this.repository.attributionPaths(storeId, window.instantFrom, window.instantTo, store.currencyCode, query.pathLimit) : Promise.resolve(null),
      this.ads.overview(storeId, { from, to, days: query.days }),
    ]);
    const count = (state: string) => rows.filter((r) => r.state === state).reduce((s, r) => s + r.orders, 0);
    return {
      contractVersion: STOREFRONT_CONTRACT_VERSION,
      range: { from, to, timezone: store.ianaTimezone },
      currency: store.currencyCode,
      firstParty: {
        label: 'Shopify orders by what the Metrico Pixel saw before them',
        model: { name: 'LAST_NON_DIRECT', note: 'The latest visit before the order that was not direct or unknown wins.' },
        orders: coverage.orders,
        ordersWithEvidence: coverage.ordersWithEvidence,
        coverage: coverage.orders > 0 ? Math.round((coverage.ordersWithEvidence / coverage.orders) * 10_000) / 10_000 : null,
        states: { attributed: count('ATTRIBUTED'), directOnly: count('DIRECT_ONLY'), noTouches: count('NO_TOUCHES'), noEvidence: coverage.orders - coverage.ordersWithEvidence },
        sources: buildAttributionSources(rows.filter((r) => r.state === 'ATTRIBUTED'), coverage.orders),
        paths: paths
          ? { state: 'AVAILABLE' as const, items: paths.map((p) => ({ path: p.path, steps: p.path.split(' > '), orders: p.orders, revenue: Math.round(p.revenue * 100) / 100 })) }
          : { state: 'PLAN_REQUIRED' as const, entitlement: 'ADVANCED_ATTRIBUTION', requiredPlan: 'PRO', items: null },
      },
      platformReported: {
        label: 'What each ad platform reports for itself',
        note: 'Platform-counted conversions and values. They are not Shopify orders or revenue and can overlap across platforms.',
        channels: adsOverview.channels.map((c) => ({
          provider: c.provider,
          displayLabel: c.displayLabel,
          connected: c.connected,
          providerReported: c.providerReported,
          firstPartyCredited: { label: c.shopify.label, state: c.shopify.state, orders: c.shopify.orders, revenue: c.shopify.revenue },
        })),
      },
      notes: STOREFRONT_NOTES,
    };
  }
}

export const storefrontService = new StorefrontService();
