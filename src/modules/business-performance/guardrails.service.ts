import { brainService, type BrainService } from '../business-knowledge/index.js';
import { addDateDays, storeDate } from '../../lib/store-dates.js';
import { analyticsRangeQuerySchema } from '../analytics-core/index.js';
import { courierOutcomesService, type CourierOutcomesService } from '../shipments/index.js';
import { moneyService, type MoneyService } from './money.service.js';
import { evaluateGuardrails, type GuardrailLimits } from './guardrails.js';

export const guardrailsQuerySchema = analyticsRangeQuerySchema;

type GoalsValue = Partial<Record<keyof GuardrailLimits, number | null>>;

/** The merchant's guardrails against real numbers (AHM-292). Read-only advice; limits are set in the Brain (GOALS) and apply on the next read. */
export class GuardrailsService {
  constructor(
    private readonly money: Pick<MoneyService, 'read'> = moneyService,
    private readonly brain: Pick<BrainService, 'read'> = brainService,
    private readonly outcomes: Pick<CourierOutcomesService, 'read'> = courierOutcomesService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(storeId: string, query: { days: number; from?: string; to?: string }) {
    const brain = await this.brain.read(storeId);
    const goals = (brain.sections as unknown as Record<string, { value: GoalsValue }>).GOALS?.value ?? {};
    const limits: GuardrailLimits = {
      maxDailyAdSpend: goals.maxDailyAdSpend ?? null,
      minContributionMarginPercent: goals.minContributionMarginPercent ?? null,
      maxRefusalRatePercent: goals.maxRefusalRatePercent ?? null,
    };
    const statement = await this.money.read(storeId, { ...query, groupBy: 'day', compare: false });
    const today = storeDate(this.now(), statement.range.timezone);
    const days = statement.buckets
      .filter((b) => b.from < today && b.from >= addDateDays(statement.range.to, -29))
      .map((b) => ({ date: b.from, adSpend: b.statement.adSpend.state === 'KNOWN' ? b.statement.adSpend.knownAmount : null }));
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
    });
    return { range: statement.range, currency: statement.currency, courierConnected, ...result };
  }
}

export const guardrailsService = new GuardrailsService();
