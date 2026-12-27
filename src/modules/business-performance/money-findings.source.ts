import { adManagerQuerySchema, adManagerService, type AdManagerService } from '../advertising/index.js';
import { brainService, type BrainService } from '../business-knowledge/index.js';
import type { FindingDraftSource } from '../intelligence/index.js';
import { moneyFindingDrafts } from './money-findings.js';
import { moneyQuerySchema, moneyService, type MoneyService } from './money.service.js';

/** Window the daily money findings read: the last 30 days against the 30 before. */
export const MONEY_FINDINGS_DAYS = 30;
/** Weeks of history the trend rules read (AHM-247). */
export const MONEY_HISTORY_WEEKS = 8;
/** A campaign must take at least this share of the spend to be named, so a small test is never the one to cut. */
const MIN_CAMPAIGN_SHARE = 0.05;
const CAMPAIGNS_NAMED = 2;
const PLATFORMS: Record<string, string> = { META: 'Meta', TIKTOK: 'TikTok', GOOGLE_ADS: 'Google Ads' };

/** The running campaigns with the lowest return. Only those in the store's currency whose platform reports a return. */
async function weakestCampaigns(ads: Pick<AdManagerService, 'read'>, storeId: string, range: { from: string; to: string }, currency: string) {
  const { items } = await ads.read(storeId, adManagerQuerySchema.parse({ from: range.from, to: range.to, level: 'campaign', status: 'ACTIVE', activity: 'SPENDING', limit: 100 }));
  const own = items.filter((c) => c.currency === currency);
  const spend = own.reduce((sum, c) => sum + c.spend, 0);
  return own
    .flatMap((c) => (c.roas !== null && c.spend >= spend * MIN_CAMPAIGN_SHARE ? [{ name: c.name, platform: PLATFORMS[c.provider] ?? 'The platform', spend: c.spend, roas: c.roas }] : []))
    .sort((a, b) => a.roas - b.roas || b.spend - a.spend)
    // The only campaign is not the weakest of anything.
    .slice(0, Math.min(CAMPAIGNS_NAMED, Math.max(0, own.length - 1)));
}

/**
 * Raises Money findings from the same statement the Money screen shows (AHM-185). Registered with the findings
 * generator at worker start-up. A failed read throws, so the last good findings stay in place.
 */
export function createMoneyFindingSource(deps: { money?: Pick<MoneyService, 'read'>; brain?: Pick<BrainService, 'read'>; ads?: Pick<AdManagerService, 'read'> } = {}): FindingDraftSource {
  const money = deps.money ?? moneyService;
  const brain = deps.brain ?? brainService;
  const ads = deps.ads ?? adManagerService;
  return async (storeId) => {
    const [statement, brainRead, weekly] = await Promise.all([
      money.read(storeId, moneyQuerySchema.parse({ days: MONEY_FINDINGS_DAYS, groupBy: 'month', compare: 'true' })),
      brain.read(storeId),
      // History is optional context: a failed or truncated read leaves the trend rules silent, never the whole run.
      money.read(storeId, moneyQuerySchema.parse({ days: MONEY_HISTORY_WEEKS * 7 + 6, groupBy: 'week', compare: 'false' })).catch(() => null),
    ]);
    const history =
      weekly && !(weekly.dataQuality ?? []).some((item) => item.code === 'ORDERS_TRUNCATED')
        ? (weekly.buckets ?? [])
            .filter((bucket) => Date.parse(`${bucket.to}T00:00:00Z`) - Date.parse(`${bucket.from}T00:00:00Z`) === 6 * 86_400_000)
            .slice(-MONEY_HISTORY_WEEKS)
            .map((bucket) => ({ from: bucket.from, to: bucket.to, statement: bucket.statement }))
        : [];
    const goals = (brainRead.sections as unknown as Record<string, { value: { targetMarginPercent?: number | null; targetCostPerOrder?: number | null } }>).GOALS?.value;
    // Names are a help, not a condition: without them the advice stays as it was.
    const campaigns = goals?.targetCostPerOrder ? await weakestCampaigns(ads, storeId, statement.range, statement.currency).catch(() => []) : [];
    return moneyFindingDrafts({
      currency: statement.currency,
      range: { from: statement.range.from, to: statement.range.to },
      total: statement.total,
      comparison: statement.comparison ? { range: statement.comparison.range, total: statement.comparison.total } : null,
      history,
      courierMode: statement.courier.mode,
      orders: statement.orders.counted,
      goals: { targetMarginPercent: goals?.targetMarginPercent ?? null, targetCostPerOrder: goals?.targetCostPerOrder ?? null },
      weakestCampaigns: campaigns,
    });
  };
}
export const moneyFindingSource = createMoneyFindingSource();
