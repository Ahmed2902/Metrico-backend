import { AppError } from '../../errors/app-error.js';
import { brainService, type BrainService } from '../business-knowledge/index.js';
import { addDateDays, storeDate } from '../../lib/store-dates.js';
import { analyticsRangeQuerySchema } from '../analytics-core/index.js';
import { campaignsInStoreCurrency, unifiedAdvertisingListQuerySchema, unifiedPaidEntityService, type UnifiedPaidEntityService } from '../advertising/index.js';
import { courierOutcomesService, type CourierOutcomesService } from '../shipments/index.js';
import { moneyService, type MoneyService } from './money.service.js';
import { CHANNEL_LIMITS, evaluateGuardrails, NO_LIMITS, type GuardrailLimits } from './guardrails.js';

export const guardrailsQuerySchema = analyticsRangeQuerySchema;

/** Campaigns are read 100 at a time. A store with more than this has no complete share, so it stays Unknown. */
const MAX_CAMPAIGN_PAGES = 5;

type GoalsValue = Partial<Record<keyof GuardrailLimits, number | null>>;

/** The merchant's guardrails against real numbers (AHM-292). Read-only advice; limits are set in the Brain (GOALS) and apply on the next read. */
export class GuardrailsService {
  constructor(
    private readonly money: Pick<MoneyService, 'read'> = moneyService,
    private readonly brain: Pick<BrainService, 'read'> = brainService,
    private readonly outcomes: Pick<CourierOutcomesService, 'read'> = courierOutcomesService,
    private readonly now: () => Date = () => new Date(),
    private readonly campaigns: Pick<UnifiedPaidEntityService, 'list'> = unifiedPaidEntityService,
  ) {}

  /** The limits as the merchant set them. Also read by the ad decisions, which say when a raise would break one. */
  async limits(storeId: string): Promise<GuardrailLimits> {
    const brain = await this.brain.read(storeId);
    const goals = (brain.sections as unknown as Record<string, { value: GoalsValue }>).GOALS?.value ?? {};
    return Object.fromEntries(Object.keys(NO_LIMITS).map((key) => [key, goals[key as keyof GuardrailLimits] ?? null])) as unknown as GuardrailLimits;
  }

  private async topCampaign(storeId: string, range: { from: string; to: string }, currency: string) {
    const rows: Array<{ name: string; spend: number }> = [];
    try {
      for (let page = 1; ; page++) {
        const result = await this.campaigns.list(storeId, 'CAMPAIGN', unifiedAdvertisingListQuerySchema.parse({ from: range.from, to: range.to, page, limit: 100 }), this.now());
        for (const item of await campaignsInStoreCurrency(result.items, currency, { current: range }, new Date())) if (item.currency === currency && (item.current.spend ?? 0) > 0) rows.push({ name: item.entity.name, spend: item.current.spend! });
        if (page * 100 >= result.pagination.total) break;
        if (page >= MAX_CAMPAIGN_PAGES) return null;
      }
    } catch (error) {
      // The plan does not let us read an ad channel yet: the share is Unknown, not a failure.
      if (error instanceof AppError && error.code === 'PLAN_CHANNEL_SELECTION_REQUIRED') return null;
      throw error;
    }
    const top = rows.reduce<{ name: string; spend: number } | null>((best, r) => (best === null || r.spend > best.spend ? r : best), null);
    return top ? { ...top, totalSpend: rows.reduce((sum, r) => sum + r.spend, 0) } : null;
  }

  async read(storeId: string, query: { days: number; from?: string; to?: string }) {
    const limits = await this.limits(storeId);
    const statement = await this.money.read(storeId, { ...query, groupBy: 'day', compare: false });
    const today = storeDate(this.now(), statement.range.timezone);
    const days = statement.buckets
      .filter((b) => b.from < today && b.from >= addDateDays(statement.range.to, -29))
      .map((b) => ({
        date: b.from,
        adSpend: b.statement.adSpend.state === 'KNOWN' ? b.statement.adSpend.knownAmount : null,
        byChannel: Object.fromEntries(CHANNEL_LIMITS.map(({ channel }) => {
          const line = b.statement.adSpend.byChannel[channel];
          return [channel, line.connection === 'CONNECTED' && line.state === 'KNOWN' ? line.knownAmount : null];
        })),
      }));
    const courierConnected = statement.courier.connected;
    let refusalRate = null;
    if (courierConnected && limits.maxRefusalRatePercent !== null) {
      const outcomes = await this.outcomes.read(storeId, query);
      refusalRate = { value: outcomes.returnToOriginRate.value, of: outcomes.returnToOriginRate.of };
    }
    const contribution = statement.total.contributionAfterAds;
    const result = evaluateGuardrails({
      limits,
      days,
      contribution: { amount: contribution.state === 'KNOWN' ? contribution.knownAmount : null, netRevenue: statement.total.revenue.netRevenue.knownAmount },
      courierConnected,
      refusalRate,
      topCampaign: limits.maxCampaignSpendSharePercent !== null ? await this.topCampaign(storeId, statement.range, statement.currency) : null,
      cash: {
        received: statement.moneyFlow.received.state === 'KNOWN' ? statement.moneyFlow.received.knownAmount : null,
        fixedCosts: statement.total.fixedCosts.state === 'KNOWN' ? statement.total.fixedCosts.knownAmount : null,
      },
    });
    return { range: statement.range, currency: statement.currency, courierConnected, ...result };
  }
}

export const guardrailsService = new GuardrailsService();
