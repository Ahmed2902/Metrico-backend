import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { isMoneyFinding } from '../stores/index.js';
import { storeDate, addDateDays } from '../../lib/store-dates.js';
import {
  DISMISS_REASONS,
  EFFECTIVE_STATUSES,
  FINDING_AREAS,
  effectiveStatus,
  impactView,
  summariseImpact,
  findingRegistry,
  findingOutcomeService,
  findingStatusService,
  findingsService,
  type EffectiveStatus,
  type FindingOutcomeView,
  type FindingArea,
  type StatusChange,
  type StoredFinding,
} from '../intelligence/index.js';
import { rankFindings, type HeroIds, type Rank, type RankGoals } from './advisor-feed.ranking.js';
import { rankTop, scrubDecisionMoney, TOP_DEFAULT, TOP_MAX } from './top-recommendations.js';
import { HIDDEN_BRAIN_TEXT } from './brain-visibility.js';
import { BrainRepository } from './brain.repository.js';
import { brainService, type BrainService } from './brain.service.js';

const UPCOMING_SEASON_DAYS = 14;
export const FINDING_ID = /^fnd_[0-9a-f]{32}$/;
export const findingParamsSchema = z.object({ findingId: z.string().regex(FINDING_ID, 'Not a finding id') });
export const feedQuerySchema = z.object({
  area: z.enum(FINDING_AREAS as [FindingArea, ...FindingArea[]]).optional(),
  /** OPEN is New and Seen together. ALL is every status including Resolved. */
  status: z.enum(['OPEN', 'ALL', ...EFFECTIVE_STATUSES] as [string, ...string[]]).default('OPEN'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});
export type FeedQuery = z.infer<typeof feedQuerySchema>;
export const topQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(TOP_MAX).default(TOP_DEFAULT) });
export type TopQuery = z.infer<typeof topQuerySchema>;

type Season = { id: string; name: string; startDate: string; endDate: string; expectedEffect: string };
type Goals = RankGoals;

const COURIER_PROMPT = {
  kind: 'COURIER_PROMPT' as const,
  id: 'courier-prompt',
  title: 'Connect a courier to see delivery findings',
  why: 'Delivery findings need your courier shipment data. Connect a courier to see them here.',
  dismissible: true,
};

function sectionValue<T>(read: Awaited<ReturnType<BrainService['read']>>, key: string): T {
  return (read.sections as Record<string, { value: unknown }>)[key]!.value as T;
}

/** The Advisor feed (AHM-176): Findings ranked for this merchant, with their status, goals and context. */
export class AdvisorFeedService {
  constructor(
    private readonly brain: Pick<BrainService, 'read'> = brainService,
    private readonly now: () => Date = () => new Date(),
    private readonly statuses: Pick<typeof findingStatusService, 'change' | 'events' | 'dismissCourierPrompt' | 'courierPromptDismissed'> = findingStatusService,
    private readonly registry: Pick<typeof findingRegistry, 'describe'> = findingRegistry,
    private readonly outcomes: Pick<typeof findingOutcomeService, 'forKeys' | 'trackRecord'> = findingOutcomeService,
    private readonly repository: Pick<BrainRepository, 'variantIds'> = new BrainRepository(),
  ) {}

  private async context(storeId: string, includeMoney: boolean) {
    const brain = await this.brain.read(storeId);
    const goals = sectionValue<Goals>(brain, 'GOALS');
    const hasGoals = Object.values(goals).some((v) => v !== null);
    const rules = sectionValue<{ items: Array<{ id: string; text: string }> }>(brain, 'RULES').items;
    const seasons = sectionValue<{ items: Season[] }>(brain, 'SEASONALITY').items;
    const heroProducts = sectionValue<{ items: Array<{ productId: string; hero: boolean }> }>(brain, 'PRODUCT_FACTS').items.filter((p) => p.hero).map((p) => p.productId);
    const today = storeDate(this.now(), brain.timeZone);
    const horizon = addDateDays(today, UPCOMING_SEASON_DAYS);
    return {
      currencyCode: brain.currencyCode,
      goals: hasGoals ? goals : null,
      heroes: heroProducts.length === 0 ? new Set<string>() : new Set([...heroProducts, ...(await this.repository.variantIds(storeId, heroProducts))]),
      rules: rules.map((r) => ({ id: r.id, text: includeMoney ? r.text : HIDDEN_BRAIN_TEXT })),
      // Running now, or starting within two weeks.
      seasons: seasons.filter((s) => s.endDate >= today && s.startDate <= horizon),
      allSeasons: seasons,
    };
  }

  private seasonIdsFor(finding: StoredFinding, seasons: Season[]): string[] {
    const from = finding.freshness.observationStart.slice(0, 10);
    const to = finding.freshness.observationEnd.slice(0, 10);
    return seasons.filter((s) => s.startDate <= to && s.endDate >= from).map((s) => s.id);
  }

  /**
   * Whether each finding's advice worked (AHM-254). Someone who may not see money gets no outcome for ad decisions: their
   * summaries carry spend and profit. A restock outcome is units only, so it stays.
   */
  private async outcomeFor(storeId: string, findings: StoredFinding[], includeMoney: boolean): Promise<(finding: StoredFinding) => FindingOutcomeView | null> {
    const found = await this.outcomes.forKeys(storeId, findings.filter((f) => f.decision !== null).map((f) => f.id));
    return (finding) => {
      const view = found.get(finding.id) ?? null;
      return view && !includeMoney && view.action !== 'RESTOCK' ? null : view;
    };
  }

  private async visibleFindings(storeId: string, includeMoney: boolean) {
    const [all, courierMode] = await Promise.all([findingsService.list(storeId, { status: 'ALL' }), findingsService.courierMode(storeId)]);
    // Courier-only rules never run without a courier, and findings they made earlier are hidden once it is disconnected.
    // Someone who may not see money does not get findings about money either: their titles and reasons say the figures in words.
    return { courierMode, findings: all.filter((f) => (courierMode !== 'none' || !this.registry.describe(f.ruleId)?.requiresCourier) && (includeMoney || !isMoneyFinding(f))) };
  }

  async feed(storeId: string, query: FeedQuery, includeMoney = true) {
    const now = this.now();
    const [ctx, { courierMode, findings }, promptDismissed, generation] = await Promise.all([this.context(storeId, includeMoney), this.visibleFindings(storeId, includeMoney), this.statuses.courierPromptDismissed(storeId), findingsService.ensureGenerated(storeId)]);
    const inArea = findings.filter((f) => !query.area || f.area === query.area);
    const withStatus = inArea.map((finding) => ({ finding, status: effectiveStatus(finding, now) }));
    const counts = Object.fromEntries(EFFECTIVE_STATUSES.map((s) => [s, withStatus.filter((x) => x.status === s).length])) as Record<EffectiveStatus, number>;
    const wanted = withStatus.filter((x) => (query.status === 'ALL' ? true : query.status === 'OPEN' ? x.status === 'NEW' || x.status === 'SEEN' : x.status === query.status));
    const ranked = rankFindings(wanted.map((x) => x.finding), ctx.goals, ctx.currencyCode, ctx.heroes);
    const statusById = new Map(withStatus.map((x) => [x.finding.id, x.status]));

    const showPrompt = courierMode === 'none' && !promptDismissed && (!query.area || query.area === 'DELIVERY') && (query.status === 'OPEN' || query.status === 'ALL' || query.status === 'NEW');
    // The courier prompt is a note, not a finding: it never counts toward the total, so a store with no courier and nothing to flag reads as empty.
    const total = ranked.length;
    const start = (query.page - 1) * query.pageSize;
    const pageRanked = ranked.slice(start, start + query.pageSize);
    const [outcomeOf, trackRecord] = await Promise.all([this.outcomeFor(storeId, pageRanked.map((x) => x.finding), includeMoney), this.outcomes.trackRecord(storeId)]);
    const pageItems: unknown[] = pageRanked.map(({ finding, rank }) => this.summary(includeMoney ? finding : scrubDecisionMoney(finding), rank, statusById.get(finding.id)!, ctx.allSeasons, outcomeOf(finding)));
    // One prompt, always last, so it never pushes a real finding off the first page.
    if (showPrompt && start + query.pageSize >= ranked.length && start <= ranked.length) pageItems.push(COURIER_PROMPT);

    return {
      page: query.page,
      pageSize: query.pageSize,
      total,
      items: pageItems,
      counts,
      /** What the listed findings are worth together, over all pages. Null for someone who may not see money. */
      impactSummary: includeMoney ? summariseImpact(ranked.map((x) => x.finding), ctx.currencyCode) : null,
      /** Decisions marked Done and what was measured afterwards. */
      trackRecord,
      courierMode,
      /** Whether findings have been generated yet. `lastSucceededAt` null means the first run is still to come. */
      generation: { status: generation.status, lastSucceededAt: generation.lastSucceededAt },
      context: { goals: ctx.goals, rules: ctx.rules, seasons: ctx.seasons },
    };
  }

  /**
   * The most important decisions, ranked by the conservative end of the money at stake (AHM-252). Open findings only (not
   * dismissed, done, snoozed or resolved), already one per entity. A Viewer gets no money findings (same rule as the feed) and
   * no amounts on the rest.
   */
  async top(storeId: string, query: TopQuery, includeMoney = true) {
    const now = this.now();
    const [ctx, { findings }, generation] = await Promise.all([this.context(storeId, includeMoney), this.visibleFindings(storeId, includeMoney), findingsService.ensureGenerated(storeId)]);
    const open = findings.filter((f) => ['NEW', 'SEEN'].includes(effectiveStatus(f, now)));
    const entries = rankTop(open, ctx.currencyCode, query.limit, includeMoney);
    const outcomeOf = await this.outcomeFor(storeId, entries.map((e) => e.finding), includeMoney);
    return {
      limit: query.limit,
      totalWithDecision: open.filter((f) => f.decision !== null).length,
      items: entries.map(({ finding, rank, pricing, rankReason }) => ({
        rank,
        pricing,
        rankReason,
        finding: this.summary(includeMoney ? finding : scrubDecisionMoney(finding), this.rankOf(finding, ctx), effectiveStatus(finding, now), ctx.allSeasons, outcomeOf(finding)),
      })),
      generation: { status: generation.status, lastSucceededAt: generation.lastSucceededAt },
    };
  }

  private rankOf(finding: StoredFinding, ctx: { goals: Goals | null; currencyCode: string; heroes: HeroIds }): Rank {
    return rankFindings([finding], ctx.goals, ctx.currencyCode, ctx.heroes)[0]!.rank;
  }

  private summary(finding: StoredFinding, rank: Rank, status: EffectiveStatus, seasons: Season[], outcome: FindingOutcomeView | null) {
    const { evidence, userStatus: _userStatus, status: _stored, ...rest } = finding;
    return {
      kind: 'FINDING' as const,
      ...rest,
      impact: { ...rest.impact, ...impactView(finding) },
      status,
      resolvedAt: status === 'RESOLVED' ? finding.clearedAt : null,
      evidenceCount: evidence.length,
      rank,
      seasonIds: this.seasonIdsFor(finding, seasons),
      outcome,
    };
  }

  /** One finding with all its evidence, the people-and-times history of its status, and the context it was ranked in. */
  async detail(storeId: string, findingId: string, includeMoney = true) {
    const now = this.now();
    const [ctx, { findings }] = await Promise.all([this.context(storeId, includeMoney), this.visibleFindings(storeId, includeMoney)]);
    const finding = findings.find((f) => f.id === findingId);
    if (!finding) throw new AppError('Finding not found', 404, 'FINDING_NOT_FOUND');
    const status = effectiveStatus(finding, now);
    const rank = rankFindings([finding], ctx.goals, ctx.currencyCode, ctx.heroes)[0]!.rank;
    const { userStatus: _userStatus, status: _stored, ...rest } = includeMoney ? finding : scrubDecisionMoney(finding);
    const outcome = (await this.outcomeFor(storeId, [finding], includeMoney))(finding);
    return {
      ...rest,
      impact: { ...rest.impact, ...impactView(includeMoney ? finding : scrubDecisionMoney(finding)) },
      status,
      resolvedAt: status === 'RESOLVED' ? finding.clearedAt : null,
      outcome,
      rank,
      seasonIds: this.seasonIdsFor(finding, ctx.allSeasons),
      history: await this.statuses.events(storeId, findingId),
      context: { goals: ctx.goals, rules: ctx.rules, seasons: ctx.seasons },
    };
  }

  async changeStatus(storeId: string, findingId: string, change: StatusChange, userId: string | null, includeMoney = true) {
    await this.detail(storeId, findingId, includeMoney);
    await this.statuses.change(storeId, findingId, change, userId);
    return this.detail(storeId, findingId, includeMoney);
  }

  async dismissCourierPrompt(storeId: string, userId: string | null) {
    await this.statuses.dismissCourierPrompt(storeId, userId);
    return { dismissed: true };
  }
}

export const advisorFeedService = new AdvisorFeedService();
export { DISMISS_REASONS };
