import type { ReadCourierSales } from '../../lib/closed-parcels.js';
import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { totalSalesValue } from '../../lib/ad-sales-value.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { unsupportedMetrics } from '../advertising-store/index.js';
import {
  adFreshnessNotes,
  inStoreCurrency,
  unifiedAdvertisingScopeService,
  unifiedAdvertisingService,
  unifiedPaidEntityService,
  type UnifiedAdvertisingListQuery,
  type UnifiedAdvertisingScopeService,
  type UnifiedAdvertisingService,
  type UnifiedPaidEntityKind,
  type UnifiedPaidEntityService,
} from '../advertising/index.js';
import { adSpendDays, buildMoneyStatement, type DayMoney } from '../business-performance/index.js';
import { featureFlagService } from '../feature-flags/index.js';
import { compareKnownFirst, deliveredRoasDrivers, roasDrivers } from '../analytics-core/index.js';
import { EGYPT_GOVERNORATES, UNKNOWN_REGION } from '../regions/index.js';
import { ADS_PROVIDERS, adChannelOfAcquisition, providerLabel, type AdsProvider } from './ads-labels.js';
import { AdsRepository, type CreditedBasketRow, type FirstPartyResultRow, type ProductSalesMatch } from './ads.repository.js';
import { breakEvenService, type BreakEvenService } from './break-even.service.js';
import { logger } from '../../lib/logger.js';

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

export const adsTrendQuerySchema = z
  .object({ from: date.optional(), to: date.optional(), days: z.coerce.number().int().min(1).max(365).default(30), provider: z.enum(['ALL', 'META', 'TIKTOK', 'GOOGLE_ADS']).default('ALL') })
  .refine((value) => Boolean(value.from) === Boolean(value.to), { message: 'from and to must be provided together' });
export type AdsTrendQuery = z.infer<typeof adsTrendQuerySchema>;

export const ADS_CONTRACT_VERSION = '1';
/** What no connected platform gives Metrico by day, said once so a screen never invents a split. */
const TREND_UNAVAILABLE = {
  device: { state: 'UNKNOWN' as const, reason: 'Delivery by device is not collected from any ad platform yet, so it is never split by guess.' },
};
const STALE_SYNC_HOURS = 48;
const TOP_AD_PRODUCTS = 20;
/** A region's delivery rate is shown as a rate only with at least this many finished shipments behind it. */
export const MIN_DELIVERY_SAMPLE = 10;
const REGION_BY_KEY = new Map(EGYPT_GOVERNORATES.map((g) => [`EG-${g.code}`, g]));
const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;
const rate = (part: number, whole: number) => (whole > 0 ? round(part / whole) : null);

interface Totals { spend: number; impressions: number; clicks: number; conversions: number | null; conversionValue: number | null }
const figures = (r: Totals) => ({
  spend: round(r.spend, 2),
  impressions: r.impressions,
  clicks: r.clicks,
  ctr: rate(r.clicks, r.impressions),
  cpc: r.clicks > 0 ? round(r.spend / r.clicks, 2) : null,
  cpm: r.impressions > 0 ? round((r.spend / r.impressions) * 1000, 2) : null,
  conversions: r.conversions === null ? null : round(r.conversions, 2),
  conversionValue: r.conversionValue === null ? null : round(r.conversionValue, 2),
  costPerConversion: r.conversions !== null && r.conversions > 0 ? round(r.spend / r.conversions, 2) : null,
  roas: r.conversionValue !== null && r.spend > 0 ? round(r.conversionValue / r.spend) : null,
});
/** Sums rows; a figure no row reports stays null instead of becoming 0. */
const sum = (rows: Totals[]): Totals => ({
  spend: rows.reduce((t, r) => t + r.spend, 0),
  impressions: rows.reduce((t, r) => t + r.impressions, 0),
  clicks: rows.reduce((t, r) => t + r.clicks, 0),
  conversions: rows.some((r) => r.conversions !== null) ? rows.reduce((t, r) => t + (r.conversions ?? 0), 0) : null,
  conversionValue: totalSalesValue(rows),
});

export class AdsService {
  constructor(
    private readonly repository: Pick<AdsRepository, 'storeSettings' | 'firstPartyResults' | 'deliveredByProvider' | 'creditedBaskets' | 'productSales' | 'ordersByRegion' | 'courierConnected' | 'courierOutcomesByRegion' | 'dailyTrend' | 'campaignTypeTotals'> = new AdsRepository(),
    private readonly advertising: Pick<UnifiedAdvertisingService, 'read' | 'dailySpend'> = unifiedAdvertisingService,
    private readonly entities: Pick<UnifiedPaidEntityService, 'list'> = unifiedPaidEntityService,
    private readonly scope: Pick<UnifiedAdvertisingScopeService, 'resolve'> = unifiedAdvertisingScopeService,
    private readonly now: () => Date = () => new Date(),
    private readonly breakEven: Pick<BreakEvenService, 'forEntities'> = breakEvenService,
    private readonly flags: Pick<typeof featureFlagService, 'isEnabled'> = featureFlagService,
    private courierSales: ReadCourierSales | null = null,
  ) {}

  /** Handed in by the composition root: the module that knows which orders count depends on this one. */
  useCourierSales(read: ReadCourierSales) {
    this.courierSales = read;
  }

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
    const known = await adSpendDays({ advertising: this.advertising, flags: this.flags }, storeId, { from, to, today: storeDate(this.now(), store.ianaTimezone), timeZone: store.ianaTimezone });
    const spendRead = known.read;
    const days: DayMoney[] = [...known.byDate].map(([day, adSpend]) => ({ date: day, adSpend, fixed: 0, oneOff: 0, returnLoss: 0, returnLossPending: 0, fixedUnavailable: 0, oneOffUnavailable: 0, returnLossUnknown: 0 }));
    const statement = buildMoneyStatement({ from, to, groupBy: 'month', orders: [], days, noAdChannels: known.noAdChannels, connectedChannels: known.connectedChannels }).total;
    const freshness = adFreshnessNotes(known.channels ?? [], from, to);

    let evidence: Awaited<ReturnType<UnifiedAdvertisingService['read']>> | null = null;
    if (!spendRead.blocked) {
      try {
        evidence = await this.advertising.read(storeId, { provider: 'ALL', days: range.days, from: range.from, to: range.to } as never, this.now());
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
      }
    }
    const firstParty = await this.repository.firstPartyResults(storeId, window.instantFrom, window.instantTo, store.currencyCode);
    const courierConnected = await this.repository.courierConnected(storeId);
    const delivered = courierConnected ? await this.repository.deliveredByProvider(storeId, window.instantFrom, window.instantTo, store.currencyCode) : null;
    // The period before, only for the delivered ROAS split: it needs orders, items and deliveries of both periods (AHM-306).
    const length = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
    const before = dateWindow(addDateDays(from, -length), addDateDays(from, -1), store.ianaTimezone);
    const [baskets, previousCredited, previousDelivered, previousBaskets] =
      delivered && evidence
        ? await Promise.all([
            this.repository.creditedBaskets(storeId, window.instantFrom, window.instantTo, store.currencyCode),
            this.repository.firstPartyResults(storeId, before.instantFrom, before.instantTo, store.currencyCode).then((r) => r.rows),
            this.repository.deliveredByProvider(storeId, before.instantFrom, before.instantTo, store.currencyCode),
            this.repository.creditedBaskets(storeId, before.instantFrom, before.instantTo, store.currencyCode),
          ])
        : [[], [], [], []];
    const now = this.now();

    const channels = ADS_PROVIDERS.map((provider) => {
      const accounts = evidence?.accounts.filter((a) => a.provider === provider) ?? [];
      const connected = spendRead.connectedProviders.includes(provider);
      const line = statement.adSpend.byChannel[provider];
      // A disconnected channel still has the spend it had: its line is the Money line, not Unknown.
      const counted = connected || (known.channels?.some((c) => c.provider === provider) ?? false);
      const providerEvidenceRow = evidence?.providerEvidence.filter((p) => p.provider === provider && p.currency === store.currencyCode).at(0) ?? null;
      const providerEvidence = providerEvidenceRow?.current ?? null;
      const roasInputs = (m: NonNullable<typeof providerEvidence>) => ({ sourceRows: m.sourceRows, spend: m.spend, impressions: m.impressions, clicks: m.clicks, purchases: m.providerConversions, purchaseValue: m.providerConversionValue });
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
        spend: { amount: spend, knownAmount: line.knownAmount, state: counted ? line.state : ('UNKNOWN' as const), coverage: line.coverage, currency: store.currencyCode },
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
          // What moved the platform ROAS since the previous period (AHM-306); null when the platform has no data to split.
          roasDrivers: providerEvidence && providerEvidenceRow?.comparison ? roasDrivers(roasInputs(providerEvidence), roasInputs(providerEvidenceRow.comparison)) : null,
        },
        shopify: {
          label: 'Shopify orders credited by the Metrico pixel',
          note: 'Shopify orders whose last non-direct visit came from this channel. It only counts orders the pixel could link to a session.',
          state: firstParty.totalOrders === 0 ? ('UNKNOWN' as const) : firstParty.ordersWithEvidence === firstParty.totalOrders ? ('KNOWN' as const) : firstParty.ordersWithEvidence === 0 ? ('UNKNOWN' as const) : ('PARTIAL' as const),
          orders: firstParty.ordersWithEvidence === 0 ? null : orders,
          revenue: firstParty.ordersWithEvidence === 0 ? null : round(revenue, 2),
          roas: firstParty.ordersWithEvidence > 0 && spend !== null && spend > 0 ? round(revenue / spend) : null,
        },
        // Platform says vs store says vs courier delivered, side by side (AHM-290). Null is Unknown, never 0.
        comparison: (() => {
          const platformOrders = providerEvidence?.providerConversions ?? null;
          const platformRevenue = providerEvidence?.providerConversionValue ?? null;
          const storeOrders = firstParty.ordersWithEvidence === 0 ? null : orders;
          const storeRevenue = firstParty.ordersWithEvidence === 0 ? null : round(revenue, 2);
          const deliveredRows = delivered?.filter((r) => adChannelOfAcquisition(r.provider) === provider) ?? [];
          const deliveredOrders = delivered === null ? null : deliveredRows.reduce((s, r) => s + r.orders, 0);
          const deliveredRevenue = delivered === null ? null : round(deliveredRows.reduce((s, r) => s + r.revenue, 0), 2);
          const over = (a: number | null, b: number | null) => (a !== null && b !== null && b > 0 ? round(((a - b) / b) * 100, 1) : null);
          return {
            platform: { orders: platformOrders, revenue: platformRevenue },
            store: { orders: storeOrders, revenue: storeRevenue },
            delivered: delivered === null ? { state: 'NO_COURIER' as const, message: 'Connect a courier to see this.', orders: null, revenue: null } : { state: 'COURIER' as const, message: null, orders: deliveredOrders, revenue: deliveredRevenue },
            platformOverStorePercent: { orders: over(platformOrders, storeOrders), revenue: over(platformRevenue, storeRevenue) },
            storeOverDeliveredPercent: { orders: over(storeOrders, deliveredOrders), revenue: over(storeRevenue, deliveredRevenue) },
            decisionsUse: 'Metrico decisions use Shopify orders credited by the pixel (assumed at order creation until a courier confirms delivery), not the platform’s own count.',
          };
        })(),
        // ROAS on delivered orders and what moved it (AHM-306). Null without a courier or without platform data for both periods.
        deliveredRoas: (() => {
          const previous = providerEvidenceRow?.comparison;
          if (delivered === null || !providerEvidence || !previous) return null;
          const total = <T extends { provider: string | null }>(rows: T[], pick: (row: T) => number | null) => {
            const own = rows.filter((r) => adChannelOfAcquisition(r.provider) === provider).map(pick);
            return own.some((v) => v === null) ? null : own.reduce<number>((s, v) => s + (v ?? 0), 0);
          };
          const inputs = (m: { spend: number | null; impressions: number | null; clicks: number | null }, rows: FirstPartyResultRow[], done: FirstPartyResultRow[], items: CreditedBasketRow[]) => ({
            spend: m.spend, impressions: m.impressions, clicks: m.clicks,
            orders: total(rows, (r) => r.orders), orderRevenue: total(rows, (r) => r.revenue), items: total(items, (r) => r.units), deliveredRevenue: total(done, (r) => r.revenue),
          });
          return {
            note: 'Delivered value of the Shopify orders the pixel credits to this channel, over the platform’s spend. Orders still on the way are not counted yet, so a recent period can still rise.',
            drivers: deliveredRoasDrivers(inputs(providerEvidence, firstParty.rows, delivered, baskets), inputs(previous, previousCredited, previousDelivered, previousBaskets)),
          };
        })(),
        dataQuality: {
          freshness: { state: latestSyncedAt === null ? ('NO_DATA' as const) : hours! > STALE_SYNC_HOURS ? ('STALE' as const) : ('FRESH' as const), latestSyncedAt: latestSyncedAt?.toISOString() ?? null, hoursSinceSync: hours === null ? null : round(hours, 1), staleAfterHours: STALE_SYNC_HOURS },
          capabilityGaps: gaps,
          fx: {
            state: accounts.length === 0 ? ('NO_ACCOUNT' as const) : currencies.includes(null) ? ('UNKNOWN_CURRENCY' as const) : currencies.every((c) => c === store.currencyCode) ? ('SAME_CURRENCY' as const) : known.channels?.some((c) => c.provider === provider && c.convertedFrom) ? ('CONVERTED' as const) : ('NOT_CONVERTED' as const),
            storeCurrency: store.currencyCode,
            accountCurrencies: currencies.filter((c): c is string => c !== null),
            note: 'Spend in another currency is converted at the exchange rate of the day it was spent; a weekend uses the last rate before it. A day without a rate is left out of spend, never added at a guessed rate.',
          },
          items: [
            ...(evidence?.dataQuality.items ?? []).filter((i) => i.provider === provider && i.code !== 'METRIC_UNAVAILABLE'), // `capabilityGaps` says these
            ...freshness.filter((n) => n.provider === provider).map((n) => ({ code: n.code, status: n.severity === 'WARNING' ? ('WARNING' as const) : ('HEALTHY' as const), surface: 'PAID_MEDIA', message: n.message, provider })),
          ],
        },
      };
    });

    const total = statement.adSpend;
    return {
      contractVersion: ADS_CONTRACT_VERSION,
      range: { from, to, timezone: store.ianaTimezone },
      currency: store.currencyCode,
      state: spendRead.blocked ? ('BLOCKED' as const) : known.noAdChannels ? ('NO_AD_ACCOUNT' as const) : ('OK' as const),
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

  /**
   * Daily delivery and platform-reported results for each connected channel, in the same shape for Meta, TikTok and
   * Google Ads (Beta): spend, impressions, clicks, CTR, CPC, CPM, conversions, conversion value, ROAS. Conversions are
   * the platform's own count, never Shopify orders. A day with no synced row is null, not zero; spend in another
   * currency is converted at the rate of its day, and a day without a rate is left out and counted. Google also gets a split by campaign type.
   */
  async trend(storeId: string, rawQuery: AdsTrendQuery) {
    const query = adsTrendQuerySchema.parse(rawQuery);
    const { store, from, to } = await this.window(storeId, query);
    const dates: string[] = [];
    for (let d = from; d <= to; d = addDateDays(d, 1)) dates.push(d);
    if (dates.length > 366) throw new AppError('The range can be at most 366 days', 400, 'ADS_BAD_RANGE');
    const base = { contractVersion: ADS_CONTRACT_VERSION, range: { from, to, timezone: store.ianaTimezone, days: dates.length }, currency: store.currencyCode, labels: { googleAds: providerLabel('GOOGLE_ADS').displayLabel } };
    let accounts: Awaited<ReturnType<UnifiedAdvertisingScopeService['resolve']>>['accounts'];
    try {
      accounts = (await this.scope.resolve({ storeId, provider: query.provider })).accounts;
    } catch (error) {
      if (error instanceof AppError && error.code === 'PLAN_CHANNEL_SELECTION_REQUIRED') return { ...base, state: 'BLOCKED' as const, blocked: error.code, channels: [], googleCampaignTypes: null, unavailable: TREND_UNAVAILABLE };
      throw error;
    }
    if (accounts.length === 0) return { ...base, state: 'NO_AD_ACCOUNT' as const, blocked: null, channels: [], googleCampaignTypes: null, unavailable: TREND_UNAVAILABLE };

    const fromDate = new Date(`${from}T00:00:00.000Z`);
    const toDate = new Date(`${to}T00:00:00.000Z`);
    const channels = [];
    let googleCampaignTypes: Awaited<ReturnType<AdsService['googleCampaignTypes']>> | null = null;
    for (const provider of ADS_PROVIDERS) {
      const providerAccounts = accounts.filter((a) => a.provider === provider);
      if (providerAccounts.length === 0) continue;
      const accountIds = providerAccounts.map((a) => a.id);
      const rows = await inStoreCurrency(await this.repository.dailyTrend(accountIds, provider === 'GOOGLE_ADS' ? 'ACCOUNT' : 'AD', fromDate, toDate), store.currencyCode, this.now());
      const own = rows.filter((r) => r.currency === store.currencyCode);
      const otherCurrencyDays = new Set(rows.filter((r) => r.currency !== store.currencyCode).map((r) => r.date)).size;
      const byDay = new Map<string, typeof own>();
      for (const r of own) byDay.set(r.date, [...(byDay.get(r.date) ?? []), r]);
      channels.push({
        ...providerLabel(provider),
        reportedBy: 'PLATFORM' as const,
        note: 'Conversions and values are the platform’s own counting. They are not Shopify orders or revenue and can overlap across platforms.',
        totals: own.length > 0 ? figures(sum(own)) : null,
        daysWithData: byDay.size,
        daysInOtherCurrency: otherCurrencyDays,
        days: dates.map((date) => {
          const day = byDay.get(date);
          return { date, ...(day ? figures(sum(day)) : null) , hasData: Boolean(day) };
        }),
        gaps: unsupportedMetrics(provider).map((g) => ({ metric: g.metric, reason: g.reason })),
      });
      if (provider === 'GOOGLE_ADS') googleCampaignTypes = await this.googleCampaignTypes(accountIds, fromDate, toDate, store.currencyCode);
    }
    return { ...base, state: 'OK' as const, blocked: null, channels, googleCampaignTypes, unavailable: TREND_UNAVAILABLE };
  }

  private async googleCampaignTypes(accountIds: string[], from: Date, to: Date, currency: string) {
    const rows = (await inStoreCurrency(await this.repository.campaignTypeTotals(accountIds, from, to), currency, this.now())).filter((r) => r.currency === currency);
    const byType = new Map<string, typeof rows>();
    for (const r of rows) byType.set(r.campaignType ?? 'UNKNOWN', [...(byType.get(r.campaignType ?? 'UNKNOWN') ?? []), r]);
    return {
      label: 'Google Ads (Beta) by campaign type',
      note: 'Performance Max reports at asset-group level, not per ad. Search and Shopping campaigns have no creative of their own.',
      items: [...byType.entries()]
        .map(([campaignType, items]) => ({ campaignType, campaigns: new Set(items.flatMap((r) => r.campaignIds)).size, ...figures(sum(items)) }))
        .sort((a, b) => (b.spend as number) - (a.spend as number) || a.campaignType.localeCompare(b.campaignType)),
    };
  }

  /**
   * Break-even and first-party results for the entities of a page (AHM-249). A failure here never takes the list down:
   * the items carry `breakEven: null` and the reason is logged.
   */
  private async breakEvenFor(storeId: string, kind: Extract<UnifiedPaidEntityKind, 'CAMPAIGN' | 'GROUP' | 'AD'>, result: Awaited<ReturnType<UnifiedPaidEntityService['list']>>) {
    try {
      return await this.breakEven.forEntities(
        storeId,
        kind,
        result.items.map((entry) => ({
          id: entry.entity.id,
          providerEntityId: entry.entity.providerEntityId,
          provider: entry.entity.account.provider as AdsProvider,
          currency: entry.currency,
          spend: entry.current.spend,
          providerRoas: entry.current.providerRoas,
        })),
        result.window.current,
      );
    } catch (error) {
      logger.warn({ err: error, storeId, kind }, 'Break-even could not be read; the entity list is returned without it');
      return new Map<string, never>();
    }
  }

  /**
   * Net sales of the orders the pixel credits to paid ads, per product, split by whether the campaign advertises that product
   * (AHM-317). A campaign Metrico has no confirmed product for is `notKnown`: it is never counted as a mismatch.
   */
  async productSales(storeId: string, rawRange: AdsRange) {
    const range = adsRangeSchema.parse(rawRange);
    const { store, from, to, window } = await this.window(storeId, range);
    // With a courier: the orders Money and the Products list count in these days, so a product never sells more from ads than in all.
    const delivered = (await this.courierSales?.(storeId, from, to)) ?? null;
    const [rows, coverage] = await Promise.all([
      this.repository.productSales(storeId, window.instantFrom, window.instantTo, store.currencyCode, delivered?.counted),
      this.repository.firstPartyResults(storeId, window.instantFrom, window.instantTo, store.currencyCode, delivered?.counted),
    ]);
    // With no attribution evidence at all nothing is known; with evidence, a bucket no sale falls in is a real 0.
    const known = coverage.ordersWithEvidence > 0;
    // One amount that is not known makes the sum unknown (docs/ORDER_DISCOUNTS.md).
    const sum = (picked: typeof rows) => {
      const total = picked.reduce<number | null>((s, r) => (s === null || r.sales === null ? null : s + r.sales), 0);
      return total === null ? null : round(total, 2);
    };
    const sales = (match: ProductSalesMatch, productId?: string) => (known ? sum(rows.filter((r) => r.match === match && (productId === undefined || r.productId === productId))) : null);
    const split = (productId?: string) => ({ matched: sales('MATCHED', productId), mismatched: sales('MISMATCHED', productId), noTag: sales('NO_TAG', productId), notKnown: sales('NOT_KNOWN', productId) });
    const products = new Map(rows.map((r) => [r.productId, r.title]));
    return {
      contractVersion: ADS_CONTRACT_VERSION,
      range: { from, to, timezone: store.ianaTimezone },
      currency: store.currencyCode,
      state: !known ? ('UNKNOWN' as const) : coverage.ordersWithEvidence === coverage.totalOrders ? ('KNOWN' as const) : ('PARTIAL' as const),
      totals: split(),
      /** Lines with no net sales figure yet. They are left out of the amounts above, so the amounts are a minimum while this is above 0. */
      linesWithoutSales: rows.reduce((s, r) => s + r.unknownLines, 0),
      /** True while stored rows are rebuilt after a switch of the line rule; the amounts they belong to are null, not a minimum. */
      recalculating: rows.some((r) => (r.recalculatingLines ?? 0) > 0),
      orders: { withEvidence: coverage.ordersWithEvidence, total: coverage.totalOrders },
      items: [...products].map(([id, title]) => ({ product: { id, title }, sales: sum(rows.filter((r) => r.productId === id)), ...split(id) })).sort((a, b) => compareKnownFirst(a.sales, b.sales) || a.product.id.localeCompare(b.product.id)).slice(0, TOP_AD_PRODUCTS),
      ...(delivered ? { revenueBasis: 'DELIVERED' as const } : {}),
      notes: [...(delivered ? ['Sales count when the courier delivers them, as on Money. Orders on their way are not in these amounts.'] : []), 'Net sales of Shopify orders whose last non-direct visit was a paid ad. The ad platforms’ own numbers are not used here.', 'A campaign advertises a product when one of its ads is linked to it, by you or with high confidence.'],
    };
  }

  /** Campaign or ad list with the same provider labels as the overview. Detail is the same list filtered to one id. */
  async entityList(storeId: string, kind: Extract<UnifiedPaidEntityKind, 'CAMPAIGN' | 'GROUP' | 'AD'>, rawQuery: AdsEntityQuery, entityId?: string) {
    const query = adsEntityQuerySchema.parse(rawQuery);
    const result = await this.entities.list(
      storeId,
      kind,
      { provider: query.provider, days: query.days, from: query.from, to: query.to, page: entityId ? 1 : query.page, limit: entityId ? 1 : query.limit, search: query.search, campaignId: query.campaignId, entityId } as UnifiedAdvertisingListQuery,
      this.now(),
    );
    const breakEven = await this.breakEvenFor(storeId, kind, result);
    // What moved this campaign, group or ad's ROAS (AHM-306), from the platform's own figures of both periods.
    const inputs = (m: (typeof result.items)[number]['current']) => ({ sourceRows: m.sourceRows, spend: m.spend, impressions: m.impressions, clicks: m.clicks, purchases: m.providerConversions, purchaseValue: m.providerConversionValue });
    const items = result.items.map((entry) => ({ ...entry, roasDrivers: entry.comparison ? roasDrivers(inputs(entry.current), inputs(entry.comparison)) : null, channel: providerLabel(entry.entity.account.provider as AdsProvider), breakEven: breakEven.get(entry.entity.id) ?? null }));
    if (entityId && items.length === 0) throw new AppError(`${kind === 'AD' ? 'Ad' : kind === 'GROUP' ? 'Ad group' : 'Campaign'} not found`, 404, 'ADS_ENTITY_NOT_FOUND');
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
