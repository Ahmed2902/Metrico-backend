import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { unsupportedMetrics } from '../advertising-store/index.js';
import {
  unifiedAdvertisingScopeService,
  unifiedAdvertisingService,
  unifiedPaidEntityService,
  type UnifiedAdvertisingListQuery,
  type UnifiedAdvertisingScopeService,
  type UnifiedAdvertisingService,
  type UnifiedPaidEntityKind,
  type UnifiedPaidEntityService,
} from '../advertising/index.js';
import { AD_PROVIDERS, buildMoneyStatement, type DayMoney } from '../business-performance/index.js';
import { EGYPT_GOVERNORATES, UNKNOWN_REGION } from '../regions/index.js';
import { ADS_PROVIDERS, adChannelOfAcquisition, providerLabel, type AdsProvider } from './ads-labels.js';
import { AdsRepository } from './ads.repository.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const adsRangeSchema = z
  .object({ from: date.optional(), to: date.optional(), days: z.coerce.number().int().min(1).max(365).default(30) })
  .refine((value) => Boolean(value.from) === Boolean(value.to), { message: 'from and to must be provided together' });
export type AdsRange = z.infer<typeof adsRangeSchema>;

export const adsEntityQuerySchema = z.object({
  provider: z.enum(['ALL', 'META', 'TIKTOK', 'GOOGLE_ADS']).default('ALL'),
  days: z.coerce.number().int().min(1).max(365).default(30),
  from: date.optional(),
  to: date.optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().max(150).optional(),
  campaignId: z.string().uuid().optional(),
});
export type AdsEntityQuery = z.infer<typeof adsEntityQuerySchema>;

export const ADS_CONTRACT_VERSION = '1';
const STALE_SYNC_HOURS = 48;
/** A region's delivery rate is shown as a rate only with at least this many finished shipments behind it. */
export const MIN_DELIVERY_SAMPLE = 10;
const REGION_BY_KEY = new Map(EGYPT_GOVERNORATES.map((g) => [`EG-${g.code}`, g]));
const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;
const rate = (part: number, whole: number) => (whole > 0 ? round(part / whole) : null);

export class AdsService {
  constructor(
    private readonly repository: Pick<AdsRepository, 'storeSettings' | 'firstPartyResults' | 'ordersByRegion' | 'courierConnected' | 'courierOutcomesByRegion'> = new AdsRepository(),
    private readonly advertising: Pick<UnifiedAdvertisingService, 'read' | 'dailySpend'> = unifiedAdvertisingService,
    private readonly entities: Pick<UnifiedPaidEntityService, 'list'> = unifiedPaidEntityService,
    private readonly scope: Pick<UnifiedAdvertisingScopeService, 'resolve'> = unifiedAdvertisingScopeService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async window(storeId: string, range: AdsRange) {
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    const from = range.from ?? addDateDays(today, -(range.days - 1));
    const to = range.to ?? today;
    return { store, from, to, window: dateWindow(from, to, store.ianaTimezone) };
  }

  /**
   * One read for the Ads overview: spend by channel, what each platform reports next to what Shopify orders the
   * first-party pixel credits to it, and the data quality of each platform. Spend goes through the same statement
   * builder the Money screen uses, so a channel's spend here is that channel's line in Money, to the cent.
   */
  async overview(storeId: string, rawRange: AdsRange) {
    const range = adsRangeSchema.parse(rawRange);
    const { store, from, to, window } = await this.window(storeId, range);
    const spendRead = await this.advertising.dailySpend(storeId, from, to);

    const days: DayMoney[] = [];
    const byDate = new Map<string, DayMoney['adSpend']>();
    for (const d of spendRead.days) byDate.set(d.date, [...(byDate.get(d.date) ?? []), { provider: d.provider, amount: d.amount, unavailable: d.unavailable }]);
    for (let d = from; d <= to; d = addDateDays(d, 1)) {
      days.push({ date: d, adSpend: byDate.get(d) ?? [], fixed: 0, oneOff: 0, returnLoss: 0, returnLossPending: 0, fixedUnavailable: 0, oneOffUnavailable: 0, returnLossUnknown: 0 });
    }
    // An ad channel the plan will not let us read leaves spend Unknown on every day, not zero (same rule as Money).
    if (spendRead.blocked) for (const d of days) d.adSpend = AD_PROVIDERS.map((provider) => ({ provider, amount: 0, unavailable: 1 }));
    const statement = buildMoneyStatement({ from, to, groupBy: 'month', orders: [], days, noAdChannels: spendRead.connectedProviders.length === 0 }).total;

    let evidence: Awaited<ReturnType<UnifiedAdvertisingService['read']>> | null = null;
    if (!spendRead.blocked) {
      try {
        evidence = await this.advertising.read(storeId, { provider: 'ALL', days: range.days, from: range.from, to: range.to } as never, this.now());
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
      }
    }
    const firstParty = await this.repository.firstPartyResults(storeId, window.instantFrom, window.instantTo, store.currencyCode);
    const now = this.now();

    const channels = ADS_PROVIDERS.map((provider) => {
      const accounts = evidence?.accounts.filter((a) => a.provider === provider) ?? [];
      const connected = spendRead.connectedProviders.includes(provider);
      const line = statement.adSpend.byChannel[provider];
      const providerEvidence = evidence?.providerEvidence.filter((p) => p.provider === provider && p.currency === store.currencyCode).at(0)?.current ?? null;
      const credited = firstParty.rows.filter((r) => adChannelOfAcquisition(r.provider) === provider);
      const orders = credited.reduce((s, r) => s + r.orders, 0);
      const revenue = credited.reduce((s, r) => s + r.revenue, 0);
      const spend = line.amount;
      const latestSyncedAt = accounts.reduce<Date | null>((latest, a) => (a.lastSyncedAt && (!latest || a.lastSyncedAt > latest) ? a.lastSyncedAt : latest), null);
      const hours = latestSyncedAt ? (now.getTime() - latestSyncedAt.getTime()) / 3_600_000 : null;
      const currencies = [...new Set(accounts.map((a) => a.currency))];
      const gaps = unsupportedMetrics(provider).map((g) => ({ metric: g.metric, reason: g.reason, ...('consequence' in g && g.consequence ? { consequence: g.consequence } : {}) }));
      return {
        ...providerLabel(provider),
        connected,
        spend: { amount: spend, knownAmount: line.knownAmount, state: connected ? line.state : ('UNKNOWN' as const), coverage: line.coverage, currency: store.currencyCode },
        providerReported: {
          label: 'Reported by the platform',
          note: 'The platform counts its own conversions and values. They are not Shopify orders or revenue and can overlap across platforms.',
          impressions: providerEvidence?.impressions ?? null,
          clicks: providerEvidence?.clicks ?? null,
          ctr: providerEvidence?.ctr ?? null,
          cpc: providerEvidence?.cpc ?? null,
          purchases: providerEvidence?.providerConversions ?? null,
          purchaseValue: providerEvidence?.providerConversionValue ?? null,
          roas: providerEvidence?.providerRoas ?? null,
        },
        shopify: {
          label: 'Shopify orders credited by the Metrico pixel',
          note: 'Shopify orders whose last non-direct visit came from this channel. It only counts orders the pixel could link to a session.',
          state: firstParty.totalOrders === 0 ? ('UNKNOWN' as const) : firstParty.ordersWithEvidence === firstParty.totalOrders ? ('KNOWN' as const) : firstParty.ordersWithEvidence === 0 ? ('UNKNOWN' as const) : ('PARTIAL' as const),
          orders: firstParty.ordersWithEvidence === 0 ? null : orders,
          revenue: firstParty.ordersWithEvidence === 0 ? null : round(revenue, 2),
          roas: firstParty.ordersWithEvidence > 0 && spend !== null && spend > 0 ? round(revenue / spend) : null,
        },
        dataQuality: {
          freshness: { state: latestSyncedAt === null ? ('NO_DATA' as const) : hours! > STALE_SYNC_HOURS ? ('STALE' as const) : ('FRESH' as const), latestSyncedAt: latestSyncedAt?.toISOString() ?? null, hoursSinceSync: hours === null ? null : round(hours, 1), staleAfterHours: STALE_SYNC_HOURS },
          capabilityGaps: gaps,
          fx: {
            state: accounts.length === 0 ? ('NO_ACCOUNT' as const) : currencies.includes(null) ? ('UNKNOWN_CURRENCY' as const) : currencies.every((c) => c === store.currencyCode) ? ('SAME_CURRENCY' as const) : ('NOT_CONVERTED' as const),
            storeCurrency: store.currencyCode,
            accountCurrencies: currencies.filter((c): c is string => c !== null),
            note: 'Spend in another currency is not converted and is left out of spend, never summed at a guessed rate.',
          },
          items: (evidence?.dataQuality.items ?? []).filter((i) => i.provider === provider),
        },
      };
    });

    const total = statement.adSpend;
    return {
      contractVersion: ADS_CONTRACT_VERSION,
      range: { from, to, timezone: store.ianaTimezone },
      currency: store.currencyCode,
      state: spendRead.blocked ? ('BLOCKED' as const) : spendRead.connectedProviders.length === 0 ? ('NO_AD_ACCOUNT' as const) : ('OK' as const),
      blocked: spendRead.blocked,
      spend: { amount: total.amount, knownAmount: total.knownAmount, state: total.state, coverage: total.coverage, matchesMoneyLine: true as const },
      channels,
      firstParty: {
        orders: firstParty.totalOrders,
        ordersWithEvidence: firstParty.ordersWithEvidence,
        coverage: rate(firstParty.ordersWithEvidence, firstParty.totalOrders),
        note: 'Orders placed before attribution evidence was recorded, or without a linked storefront session, have none and are not credited to any channel.',
      },
      labels: { googleAds: providerLabel('GOOGLE_ADS').displayLabel },
    };
  }

  /** Campaign or ad list with the same provider labels as the overview. Detail is the same list filtered to one id. */
  async entityList(storeId: string, kind: Extract<UnifiedPaidEntityKind, 'CAMPAIGN' | 'AD'>, rawQuery: AdsEntityQuery, entityId?: string) {
    const query = adsEntityQuerySchema.parse(rawQuery);
    const result = await this.entities.list(
      storeId,
      kind,
      { provider: query.provider, days: query.days, from: query.from, to: query.to, page: entityId ? 1 : query.page, limit: entityId ? 1 : query.limit, search: query.search, campaignId: query.campaignId, entityId } as UnifiedAdvertisingListQuery,
      this.now(),
    );
    const items = result.items.map((entry) => ({ ...entry, channel: providerLabel(entry.entity.account.provider as AdsProvider) }));
    if (entityId && items.length === 0) throw new AppError(`${kind === 'AD' ? 'Ad' : 'Campaign'} not found`, 404, 'ADS_ENTITY_NOT_FOUND');
    return { contractVersion: ADS_CONTRACT_VERSION, ...result, items };
  }

  /**
   * Regions: orders and order value per region, and delivery outcomes where a courier is connected. Spend by region is
   * not available: no connected ad platform gives Metrico a region breakdown yet, so it is Unknown, not spread by guess.
   */
  async regions(storeId: string, rawRange: AdsRange) {
    const range = adsRangeSchema.parse(rawRange);
    const { store, from, to, window } = await this.window(storeId, range);
    const [orders, courierConnected] = await Promise.all([
      this.repository.ordersByRegion(storeId, window.instantFrom, window.instantTo, store.currencyCode),
      this.repository.courierConnected(storeId),
    ]);
    const outcomes = courierConnected ? await this.repository.courierOutcomesByRegion(storeId, window.instantFrom, window.instantTo) : [];

    type Row = { key: string | null; name: string; nameAr: string | null; orders: number; revenue: number; shipments: number; delivered: number; returned: number; failed: number };
    const blank = (key: string | null, name: string, nameAr: string | null): Row => ({ key, name, nameAr, orders: 0, revenue: 0, shipments: 0, delivered: 0, returned: 0, failed: 0 });
    const rows = new Map<string, Row>();
    const unknown = blank(null, UNKNOWN_REGION, null);
    const rowFor = (regionKey: string | null) => {
      const g = regionKey ? REGION_BY_KEY.get(regionKey) : undefined;
      if (!g || !regionKey) return unknown;
      const existing = rows.get(regionKey) ?? blank(regionKey, g.name, g.nameAr);
      rows.set(regionKey, existing);
      return existing;
    };
    for (const o of orders) {
      const row = rowFor(o.regionKey);
      row.orders += o.orders;
      row.revenue += o.revenue;
    }
    for (const o of outcomes) {
      const row = rowFor(o.regionKey);
      row.shipments += o.shipments;
      row.delivered += o.delivered;
      row.returned += o.returned;
      row.failed += o.failed;
    }
    const present = (row: Row) => {
      const resolved = row.delivered + row.returned + row.failed;
      const enough = resolved >= MIN_DELIVERY_SAMPLE;
      return {
        regionKey: row.key,
        name: row.name,
        nameAr: row.nameAr,
        orders: row.orders,
        orderValue: round(row.revenue, 2),
        spend: { state: 'UNKNOWN' as const, amount: null, reason: 'No connected ad platform gives Metrico a region breakdown yet.' },
        revenueBasis: courierConnected ? ('COURIER_CONFIRMED_WHERE_LINKED' as const) : ('ASSUMED_AT_ORDER_CREATION' as const),
        delivery: courierConnected
          ? { state: 'COURIER' as const, shipments: row.shipments, finished: resolved, delivered: row.delivered, returned: row.returned, failed: row.failed, deliveryRate: enough ? rate(row.delivered, resolved) : null, returnRate: enough ? rate(row.returned, resolved) : null, failedRate: enough ? rate(row.failed, resolved) : null, lowSample: !enough }
          : { state: 'NEEDS_COURIER' as const, message: 'Connect a courier to see this.' },
      };
    };
    const items = [...rows.values()].sort((a, b) => b.orders - a.orders || a.name.localeCompare(b.name)).map(present);
    const totalOrders = orders.reduce((s, o) => s + o.orders, 0);
    return {
      contractVersion: ADS_CONTRACT_VERSION,
      range: { from, to, timezone: store.ianaTimezone },
      currency: store.currencyCode,
      courier: { connected: courierConnected, mode: courierConnected ? ('COURIER_CONNECTED' as const) : ('NO_COURIER' as const) },
      orders: totalOrders,
      regions: items,
      unknownRegion: present(unknown),
      spend: { state: 'UNKNOWN' as const, reason: 'Spend by region needs a provider region breakdown, which is not collected yet. Spend is never spread across regions by a guess.' },
      notes: [
        'Order value is the Shopify order total in the store currency. Cancelled and test orders are left out. No address, name or phone is returned, only region names.',
        courierConnected ? `Delivery rates need at least ${MIN_DELIVERY_SAMPLE} finished shipments in a region; fewer show counts only.` : 'Revenue is assumed at order creation until a courier is connected.',
      ],
    };
  }
}

export const adsService = new AdsService();
