import { AppError } from '../../errors/app-error.js';
import { adSpendGap, type SpendGap } from '../../lib/ad-spend-gap.js';
import { salesValueMissing } from '../../lib/ad-sales-value.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { adSpendChannels, funnelOf, hasUnreadDays, inStoreCurrency, unifiedAdvertisingScopeService, unifiedAdvertisingService, type UnifiedAdvertisingScopeService, type UnifiedAdvertisingService } from '../advertising/index.js';
import { featureFlagService } from '../feature-flags/index.js';
import { creativeFatigueSignals } from '../intelligence/index.js';
import { buildAdsBoard, type BoardAim, type BoardCredited, type BoardPeriod, type BoardPlatformInput } from './ads-board.js';
import { ADS_PROVIDERS, adChannelOfAcquisition, type AdsProvider } from './ads-labels.js';
import { AdsRepository, type AdFactRow, type CreditedBasketRow, type TrendRow } from './ads.repository.js';
import { ADS_CONTRACT_VERSION, adsRangeSchema, type AdsRange } from './ads.service.js';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const add = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

interface AdTotals { spend: number; impressions: number; clicks: number; purchases: number | null; value: number | null; valueMissing: boolean; weighted: number; weightedImpressions: number }
const addFact = (t: AdTotals | undefined, r: AdFactRow): AdTotals => ({
  spend: (t?.spend ?? 0) + r.spend,
  impressions: (t?.impressions ?? 0) + r.impressions,
  clicks: (t?.clicks ?? 0) + r.clicks,
  purchases: add(t?.purchases ?? null, r.conversions),
  value: add(t?.value ?? null, r.conversionValue),
  valueMissing: (t?.valueMissing ?? false) || salesValueMissing(r),
  weighted: (t?.weighted ?? 0) + (r.frequency !== null ? r.frequency * r.impressions : 0),
  weightedImpressions: (t?.weightedImpressions ?? 0) + (r.frequency !== null ? r.impressions : 0),
});
const signalsInput = (t: AdTotals) => ({
  impressions: t.impressions,
  spend: t.spend,
  frequency: t.weightedImpressions > 0 ? t.weighted / t.weightedImpressions : null,
  ctr: t.impressions > 0 ? t.clicks / t.impressions : null,
  cpa: t.purchases !== null && t.purchases > 0 ? t.spend / t.purchases : null,
  roas: t.value !== null && !t.valueMissing && t.spend > 0 ? t.value / t.spend : null,
});

/** Ads with fatigue symptoms by the rule the findings use. Null when no ad ran enough, or reports the frequency, to judge. */
export function countFatiguedAds(current: AdFactRow[], previous: AdFactRow[]): number | null {
  const byAd = (rows: AdFactRow[]) => {
    const out = new Map<string, AdTotals>();
    for (const r of rows) if (r.adId) out.set(r.adId, addFact(out.get(r.adId), r));
    return out;
  };
  const accountOf = new Map(current.map((r) => [r.adId, r.accountId]));
  const accountSpend = new Map<string, number>();
  for (const r of current) accountSpend.set(r.accountId, (accountSpend.get(r.accountId) ?? 0) + r.spend);
  const before = byAd(previous);
  const states = [...byAd(current)].flatMap(([adId, now]) => {
    const then = before.get(adId);
    if (!then) return [];
    const total = accountSpend.get(accountOf.get(adId)!) ?? 0;
    return [creativeFatigueSignals(signalsInput(now), signalsInput(then), total > 0 ? now.spend / total : 0).state];
  });
  const judged = states.filter((s) => s !== 'UNKNOWN');
  return judged.length === 0 ? null : judged.filter((s) => s === 'SIGNALS').length;
}

/** Spend and views per campaign aim, in the store currency. */
async function aimsIn(rows: Awaited<ReturnType<AdsRepository['campaignAims']>>, currency: string, now: Date): Promise<BoardAim[]> {
  const out = new Map<string | null, BoardAim>();
  for (const row of await inStoreCurrency(rows, currency, now)) {
    if (row.currency !== currency) continue;
    const aim = out.get(row.aim) ?? { aim: row.aim, spend: 0, impressions: 0 };
    out.set(row.aim, { ...aim, spend: aim.spend + row.spend, impressions: aim.impressions + row.impressions });
  }
  return [...out.values()];
}

export class AdsBoardService {
  constructor(
    private readonly repository: Pick<AdsRepository, 'storeSettings' | 'dailyTrend' | 'adFacts' | 'campaignAims' | 'creditedBaskets' | 'firstPartyResults' | 'deliveredByProvider' | 'courierConnected'> = new AdsRepository(),
    private readonly scope: Pick<UnifiedAdvertisingScopeService, 'resolve'> = unifiedAdvertisingScopeService,
    private readonly now: () => Date = () => new Date(),
    private readonly advertising: Pick<UnifiedAdvertisingService, 'adChannels'> = unifiedAdvertisingService,
    private readonly flags: Pick<typeof featureFlagService, 'isEnabled'> = featureFlagService,
  ) {}

  async board(storeId: string, rawRange: AdsRange) {
    const range = adsRangeSchema.parse(rawRange);
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const currency = store.currencyCode;
    const today = storeDate(this.now(), store.ianaTimezone);
    const to = range.to ?? today;
    const from = range.from ?? addDateDays(to, -(range.days - 1));
    const length = Math.round((day(to).getTime() - day(from).getTime()) / 86_400_000) + 1;
    if (length < 1 || length > 366) throw new AppError('The range must be between 1 and 366 days', 400, 'ADS_BAD_RANGE');
    const previousTo = addDateDays(from, -1);
    const previousFrom = addDateDays(from, -length);
    const base = { contractVersion: ADS_CONTRACT_VERSION, range: { from, to, timezone: store.ianaTimezone }, comparison: { from: previousFrom, to: previousTo }, currency };

    let accounts: Awaited<ReturnType<UnifiedAdvertisingScopeService['resolve']>>['accounts'];
    try {
      accounts = (await this.scope.resolve({ storeId, provider: 'ALL' })).accounts;
    } catch (error) {
      if (error instanceof AppError && error.code === 'PLAN_CHANNEL_SELECTION_REQUIRED') return { ...base, state: 'BLOCKED' as const, courierConnected: null, platforms: [], views: null };
      throw error;
    }
    const courierConnected = await this.repository.courierConnected(storeId);
    if (accounts.length === 0) return { ...base, state: 'NO_AD_ACCOUNT' as const, courierConnected, platforms: [], views: null };

    const windows = { current: dateWindow(from, to, store.ianaTimezone), previous: dateWindow(previousFrom, previousTo, store.ianaTimezone) };
    const baskets = {
      current: await this.repository.creditedBaskets(storeId, windows.current.instantFrom, windows.current.instantTo, currency),
      previous: await this.repository.creditedBaskets(storeId, windows.previous.instantFrom, windows.previous.instantTo, currency),
    };

    // As in Money and the Ads overview: days a stopped channel was not read for are not days without spend, and a disconnected channel keeps the spend it had.
    const known = await adSpendChannels({ advertising: this.advertising, flags: this.flags }, storeId, today);
    const counted = [...accounts.map(({ id, provider }) => ({ id, provider })), ...(known?.disconnectedAccounts ?? [])];

    const platforms: BoardPlatformInput[] = [];
    for (const provider of ADS_PROVIDERS) {
      const ids = counted.filter((a) => a.provider === provider).map((a) => a.id);
      if (ids.length === 0) continue;
      const [trend, facts, aims, previousAims] = await Promise.all([
        this.repository.dailyTrend(ids, provider === 'GOOGLE_ADS' ? 'ACCOUNT' : 'AD', day(previousFrom), day(to)).then((rows) => inStoreCurrency(rows, currency, this.now())),
        this.repository.adFacts(ids, day(previousFrom), day(to)).then((rows) => inStoreCurrency(rows, currency, this.now())),
        this.repository.campaignAims(ids, provider, day(from), day(to)).then((rows) => aimsIn(rows, currency, this.now())),
        this.repository.campaignAims(ids, provider, day(previousFrom), day(previousTo)).then((rows) => aimsIn(rows, currency, this.now())),
      ]);
      const connected = accounts.some((a) => a.provider === provider);
      if (!connected && trend.length === 0) continue;
      const channel = known?.freshness.find((c) => c.provider === provider);
      const own = facts.filter((f) => f.currency === currency);
      const inCurrent = <T extends { date: string }>(rows: T[]) => rows.filter((r) => r.date >= from);
      const inPrevious = <T extends { date: string }>(rows: T[]) => rows.filter((r) => r.date < from);
      platforms.push({
        provider,
        current: period(inCurrent(trend), inCurrent(own), aims, baskets.current, provider, currency, hasUnreadDays(channel, from, to, today), adSpendGap(provider, channel, { from, to })),
        previous: period(inPrevious(trend), inPrevious(own), previousAims, baskets.previous, provider, currency, hasUnreadDays(channel, previousFrom, previousTo, today), adSpendGap(provider, channel, { from: previousFrom, to: previousTo })),
        // Nothing can be done about the ads of a channel that is gone.
        fatiguedAds: !connected ? null : countFatiguedAds(inCurrent(own), inPrevious(own)),
      });
    }

    const deliveredIn = async (window: (typeof windows)['current']) => {
      const evidence = await this.repository.firstPartyResults(storeId, window.instantFrom, window.instantTo, currency);
      if (evidence.ordersWithEvidence === 0) return null;
      const connected = new Set(platforms.map((p) => p.provider));
      const rows = await this.repository.deliveredByProvider(storeId, window.instantFrom, window.instantTo, currency);
      return rows.filter((r) => { const channel = adChannelOfAcquisition(r.provider); return channel !== null && connected.has(channel); }).reduce((t, r) => t + r.revenue, 0);
    };
    const delivered = courierConnected ? { current: await deliveredIn(windows.current), previous: await deliveredIn(windows.previous) } : null;

    return { ...base, state: 'OK' as const, courierConnected, ...buildAdsBoard({ from, to, previousFrom, previousTo, platforms, delivered }) };
  }
}

function period(trend: TrendRow[], facts: AdFactRow[], aims: BoardAim[], baskets: CreditedBasketRow[], provider: AdsProvider, currency: string, unread: boolean, gap: SpendGap): BoardPeriod {
  const partial = unread || trend.some((r) => r.currency !== currency);
  const funnels = facts.map((f) => funnelOf(f.providerMetrics));
  const withFrequency = facts.filter((f) => f.frequency !== null && f.impressions > 0);
  const credited = baskets.filter((b) => adChannelOfAcquisition(b.provider) === provider);
  const all = (pick: (b: CreditedBasketRow) => number | null) => (credited.some((b) => pick(b) === null) ? null : credited.reduce((t, b) => t + pick(b)!, 0));
  return {
    days: trend.filter((r) => r.currency === currency).map((r) => ({ date: r.date, spend: r.spend, impressions: r.impressions, clicks: r.clicks, purchases: r.conversions, purchaseValue: r.conversionValue })),
    partial,
    ...(partial ? { missing: [gap] } : {}),
    landingPageViews: funnels.reduce<number | null>((t, f) => add(t, f?.landingPageViews ?? null), null),
    addToCart: funnels.reduce<number | null>((t, f) => add(t, f?.addToCart ?? null), null),
    frequency: withFrequency.length ? { weighted: withFrequency.reduce((t, f) => t + f.frequency! * f.impressions, 0), impressions: withFrequency.reduce((t, f) => t + f.impressions, 0) } : null,
    aims,
    credited: { orders: credited.reduce((t, b) => t + b.orders, 0), units: all((b) => b.units), subtotal: all((b) => b.subtotal), discounts: all((b) => b.discounts) } satisfies BoardCredited,
  };
}

export const adsBoardService = new AdsBoardService();
