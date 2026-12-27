import { logger } from '../../../lib/logger.js';
import { nextDailySyncInstant } from '../../../lib/store-dates.js';
import { intelligenceService, type IntelligenceService } from '../core/intelligence.service.js';
import type { RecommendationDraft } from '../intelligence.types.js';
import { loadEntityNames } from '../recommendations/recommendation-lifecycle.service.js';
import { recommendationLifecycleRepository } from '../recommendations/recommendation-lifecycle.repository.js';
import { recommendationHasRequiredEvidence } from '../recommendations/recommendation-public-contract.js';
import { findingRegistry } from './default-registry.js';
import { resolveDecisionPrecedence } from './decision.js';
import type { FindingRegistry } from './finding-registry.js';
import type { Finding, FindingArea } from './finding.types.js';
import { FindingsRepository } from './findings.repository.js';

/**
 * A domain that raises findings from its own numbers (for example Money) registers one. It returns drafts for one store.
 * It does its own evidence checks. A source that throws fails the whole run, so findings from the last good run stay in place
 * instead of being cleared for a source that merely could not be read.
 */
export type FindingDraftSource = (storeId: string, now: Date) => Promise<RecommendationDraft[]>;

/**
 * Inventory rules the snapshot still computes for recommendations but that no longer become Findings (AHM-201). They used the
 * store-wide default lead time and an approximate sales pace. The inventory findings source raises the same conditions from the
 * per-variant forecast (AHM-199) with its own lead times, so the Advisor shows one inventory answer. Shared-exposure inventory
 * conflicts stay: spend shared across several products has no per-product replacement.
 */
export const RETIRED_SNAPSHOT_FINDING_RULES: ReadonlySet<string> = new Set(['inventory_runway_risk', 'inventory_spend_conflict', 'unified_inventory_paid_spend_conflict', 'unified_inventory_overstock_weak_demand']);

/** The snapshot's recommendations as readers may see them: none from a rule whose answer now comes from the per-variant forecast. */
export const currentRecommendations = <T extends { ruleId: string }>(rows: readonly T[]): T[] => rows.filter((row) => !RETIRED_SNAPSHOT_FINDING_RULES.has(row.ruleId));

const CLAIM_STALE_MS = 15 * 60_000;
/** After a sync, wait a little so several syncs in a row cause one recompute. */
const RECOMPUTE_DEBOUNCE_MS = 2 * 60_000;
const RETRY_BASE_MS = 5 * 60_000;
const RETRY_MAX_MS = 6 * 3_600_000;

/** Turns today's rule results into stored Findings (AHM-175). Advice only: nothing here acts on an ad platform. */
export class FindingsService {
  constructor(
    private readonly repository: FindingsRepository = new FindingsRepository(),
    private readonly intelligence: Pick<IntelligenceService, 'snapshot'> = intelligenceService,
    private readonly registry: FindingRegistry = findingRegistry,
    private readonly now: () => Date = () => new Date(),
    private readonly loadNames: (storeId: string, drafts: RecommendationDraft[]) => Promise<ReadonlyMap<string, string>> = (storeId, drafts) =>
      loadEntityNames(recommendationLifecycleRepository, storeId, drafts as Array<RecommendationDraft & { priority: number }>),
  ) {}

  private readonly sources: FindingDraftSource[] = [];

  /** Adds a draft source. Called once at start-up by the process that generates findings. */
  registerSource(source: FindingDraftSource): this {
    if (!this.sources.includes(source)) this.sources.push(source);
    return this;
  }

  /** Findings for one store right now, without storing anything. Rules without a registration are reported, never guessed. */
  async build(storeId: string, now = this.now()): Promise<{ findings: Finding[]; unregisteredRules: string[] }> {
    const snapshot = await this.intelligence.snapshot(storeId, now);
    const snapshotDrafts = currentRecommendations(snapshot.recommendations).filter((draft) => recommendationHasRequiredEvidence(draft, snapshot.dataQuality));
    const sourceDrafts = (await Promise.all(this.sources.map((source) => source(storeId, now)))).flat();
    // Snapshot drafts come first (highest priority first); a source draft with the same id never replaces them.
    const drafts = [...snapshotDrafts, ...sourceDrafts];
    const [courierMode, names] = await Promise.all([this.repository.courierMode(storeId), this.loadNames(storeId, drafts)]);
    const findings = new Map<string, Finding>();
    const unregistered = new Set<string>();
    // Drafts arrive highest priority first, so when two collide on one id the more important one wins.
    for (const draft of drafts) {
      // Courier-only rules do not run without a courier.
      if (courierMode === 'none' && this.registry.describe(draft.ruleId)?.requiresCourier) continue;
      const finding = this.registry.toFinding(draft, { storeId, now, courierMode, names });
      if (!finding) unregistered.add(draft.ruleId);
      else if (!findings.has(finding.id)) findings.set(finding.id, finding);
    }
    // One decision per entity: the higher-precedence decision keeps it, the others stay as plain findings (AHM-250).
    return { findings: resolveDecisionPrecedence([...findings.values()]), unregisteredRules: [...unregistered].sort() };
  }

  async generate(storeId: string, now = this.now()) {
    const { findings, unregisteredRules } = await this.build(storeId, now);
    if (unregisteredRules.length > 0) logger.warn({ storeId, unregisteredRules }, 'Advisor rules produced results with no Finding registration');
    const counts = await this.repository.sync(storeId, findings, now);
    return { ...counts, total: findings.length, unregisteredRules };
  }

  /**
   * One run for a store that has no worker (the demo): generate, then record the run so the feed does not ask for another.
   * Never schedules anything.
   */
  async generateOnce(storeId: string, now = this.now()) {
    const result = await this.generate(storeId, now);
    await this.repository.markGenerated(storeId, now, result.total);
    return result;
  }

  courierMode(storeId: string) {
    return this.repository.courierMode(storeId);
  }

  get(storeId: string, findingId: string) {
    return this.repository.get(storeId, findingId);
  }

  list(storeId: string, filter: { area?: FindingArea; status?: 'ACTIVE' | 'CLEARED' | 'ALL' } = {}) {
    return this.repository.list(storeId, filter);
  }

  /**
   * A store whose findings were never generated (new store, or the daily run has not come yet) should not show an empty Advisor
   * while other screens already show advice. Asks for one run, unless one is running or already asked for.
   */
  async ensureGenerated(storeId: string): Promise<{ status: string; lastSucceededAt: Date | null }> {
    const state = await this.repository.generationState(storeId);
    const never = !state || !state.lastSucceededAt;
    if (never && state?.status !== 'RUNNING' && !state?.requestedAt) await this.requestRecompute(storeId);
    return { status: state?.status ?? 'IDLE', lastSucceededAt: state?.lastSucceededAt ?? null };
  }

  /** Called after a sync finishes. Many calls in a short time cause one recompute. */
  async requestRecompute(storeId: string): Promise<void> {
    const at = new Date(this.now().getTime() + RECOMPUTE_DEBOUNCE_MS);
    await this.repository.requestRecompute(storeId, at);
    await this.repository.scheduleWork(at);
  }

  /** Worker entry. Returns true when more stores are likely due, so the worker runs again at once. */
  async processDue(limit = 2): Promise<{ claimed: number }> {
    const now = this.now();
    await this.repository.ensureStates(now);
    const claims = await this.repository.claimDue(limit, now, new Date(now.getTime() - CLAIM_STALE_MS));
    for (const claim of claims) {
      try {
        const result = await this.generate(claim.storeId, now);
        const zone = (await this.repository.storeTimezone(claim.storeId)) ?? 'UTC';
        await this.repository.completeSuccess({ storeId: claim.storeId, claimToken: claim.claimToken, now: this.now(), requestedBefore: now, nextDailyAt: nextDailySyncInstant(this.now(), zone), findingCount: result.total, unregisteredRules: result.unregisteredRules });
      } catch (error) {
        const failures = await this.repository.failureCount(claim.storeId);
        const retryAt = new Date(this.now().getTime() + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(failures, 8)));
        logger.error({ err: error, storeId: claim.storeId }, 'Finding generation failed; will retry');
        await this.repository.completeFailure({ storeId: claim.storeId, claimToken: claim.claimToken, retryAt, error: error instanceof Error ? error.message : 'Finding generation failed' });
      }
    }
    // Wake again at the next due time. Never sooner than 30 seconds, so a locked or retrying store cannot spin the worker.
    const next = await this.repository.nextWake();
    if (next) await this.repository.scheduleWork(new Date(Math.max(next.getTime(), this.now().getTime() + 30_000)));
    return { claimed: claims.length };
  }

  /** When the worker should next wake. Null when no store needs work. */
  nextWake() {
    return this.repository.nextWake();
  }
}

export const findingsService = new FindingsService();
