import type { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import type { UnifiedAdvertisingAccountRow } from '../read/advertising.repository.js';
import { funnelOf, type DayFact, type ManagerIdentity } from './ad-manager.js';

const MAX_ENTITIES = 5000;
const num = (v: Prisma.Decimal | bigint | number | null | undefined) => (v == null ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const field = (data: Prisma.JsonValue | null, key: string): string | null => (data && typeof data === 'object' && !Array.isArray(data) && typeof data[key] === 'string' ? (data[key] as string) : null);
function mediaOf(r: { format: string | null; providerData: Prisma.JsonValue | null; creative: { imageUrl: string | null; thumbnailUrl: string | null; videoId: string | null; deletedAt: Date | null } | null }) {
  const gone = r.creative?.deletedAt != null;
  return { format: r.format, imageUrl: gone ? null : (r.creative?.imageUrl ?? field(r.providerData, 'imageUrl')), thumbnailUrl: gone ? null : (r.creative?.thumbnailUrl ?? field(r.providerData, 'thumbnailUrl')), videoId: gone ? null : (r.creative?.videoId ?? field(r.providerData, 'videoId')) };
}
const day = (d: Date) => d.toISOString().slice(0, 10);

export class AdManagerRepository {
  async identities(kind: 'campaign' | 'ad', accounts: UnifiedAdvertisingAccountRow[], search?: string): Promise<ManagerIdentity[]> {
    const accountIds = accounts.map((a) => a.id);
    if (accountIds.length === 0) return [];
    const accountById = new Map(accounts.map((a) => [a.id, a]));
    const where = { accountId: { in: accountIds }, deletedAt: null, ...(search ? { name: { contains: search, mode: 'insensitive' as const } } : {}) };
    if (kind === 'campaign') {
      const rows = await prisma.advertisingCampaign.findMany({ where, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: MAX_ENTITIES, select: { id: true, name: true, status: true, effectiveStatus: true, objective: true, budgetAmount: true, budgetMode: true, accountId: true } });
      return rows.map((r) => ({ id: r.id, name: r.name, status: r.status, effectiveStatus: r.effectiveStatus, provider: accountById.get(r.accountId)!.provider, accountName: accountById.get(r.accountId)!.name, currency: accountById.get(r.accountId)!.currency, objective: r.objective, budgetAmount: num(r.budgetAmount), budgetMode: r.budgetMode, campaign: null, media: null }));
    }
    const rows = await prisma.advertisingAd.findMany({ where, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: MAX_ENTITIES, select: { id: true, name: true, status: true, effectiveStatus: true, accountId: true, format: true, providerData: true, creative: { select: { imageUrl: true, thumbnailUrl: true, videoId: true, deletedAt: true } }, campaign: { select: { id: true, name: true, objective: true } } } });
    return rows.map((r) => ({ id: r.id, name: r.name, status: r.status, effectiveStatus: r.effectiveStatus, provider: accountById.get(r.accountId)!.provider, accountName: accountById.get(r.accountId)!.name, currency: accountById.get(r.accountId)!.currency, objective: r.campaign?.objective ?? null, budgetAmount: null, budgetMode: null, campaign: r.campaign ? { id: r.campaign.id, name: r.campaign.name } : null, media: mediaOf(r) }));
  }

  /**
   * Daily facts keyed by entity id. Campaign rows use the campaign-level facts every platform reports (spend, results,
   * revenue), and take funnel facts from the ad-level rows of the same campaign (Meta). Ad rows use ad-level facts.
   */
  async facts(kind: 'campaign' | 'ad', accountIds: string[], from: Date, to: Date): Promise<Map<string, DayFact[]>> {
    const out = new Map<string, DayFact[]>();
    if (accountIds.length === 0) return out;
    const base = { accountId: { in: accountIds }, date: { gte: from, lte: to } };
    const select = { campaignId: true, adId: true, date: true, spend: true, impressions: true, reach: true, clicks: true, conversions: true, conversionValue: true, providerMetrics: true } as const;
    const push = (id: string | null, fact: DayFact) => {
      if (id) out.set(id, [...(out.get(id) ?? []), fact]);
    };
    if (kind === 'ad') {
      const rows = await prisma.advertisingDailyMetric.findMany({ where: { ...base, level: 'AD', adId: { not: null } }, select });
      for (const r of rows) push(r.adId, { date: day(r.date), spend: num(r.spend) ?? 0, impressions: Number(r.impressions), reach: num(r.reach), clicks: Number(r.clicks), conversions: num(r.conversions), conversionValue: num(r.conversionValue), funnel: funnelOf(r.providerMetrics) });
      return out;
    }
    const [campaignRows, adRows] = await Promise.all([
      prisma.advertisingDailyMetric.findMany({ where: { ...base, level: 'CAMPAIGN', campaignId: { not: null } }, select: { ...select, providerMetrics: false } }),
      prisma.advertisingDailyMetric.findMany({ where: { ...base, level: 'AD', campaignId: { not: null } }, select }),
    ]);
    const funnelByKey = new Map<string, DayFact['funnel']>();
    for (const r of adRows) {
      const f = funnelOf(r.providerMetrics);
      if (!f) continue;
      const k = `${r.campaignId}:${day(r.date)}`;
      const prev = funnelByKey.get(k);
      const add = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));
      funnelByKey.set(k, prev ? { addToCart: add(prev.addToCart, f.addToCart), landingPageViews: add(prev.landingPageViews, f.landingPageViews), linkClicks: add(prev.linkClicks, f.linkClicks), outboundClicks: add(prev.outboundClicks, f.outboundClicks), video3s: add(prev.video3s, f.video3s), thruplay: add(prev.thruplay, f.thruplay) } : f);
    }
    for (const r of campaignRows) push(r.campaignId, { date: day(r.date), spend: num(r.spend) ?? 0, impressions: Number(r.impressions), reach: num(r.reach), clicks: Number(r.clicks), conversions: num(r.conversions), conversionValue: num(r.conversionValue), funnel: funnelByKey.get(`${r.campaignId}:${day(r.date)}`) ?? null });
    return out;
  }
}
