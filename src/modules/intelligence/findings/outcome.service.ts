import { logger } from '../../../lib/logger.js';
import { addDateDays, storeDate } from '../../../lib/store-dates.js';
import type { FindingDecision } from './decision.types.js';
import { isOutcomeAction, judgeOutcome, outcomeWindows, taxRuleChanged, type OutcomeAction, type OutcomeMeasurer, type OutcomeSnapshot, type OutcomeTarget } from './outcome.js';
import { FindingOutcomeRepository, type OutcomeRecord } from './outcome.repository.js';

/** A waiting outcome that cannot be read for this long after its review day is closed as inconclusive instead of retried for ever. */
const GIVE_UP_AFTER_DAYS = 14;
const DAY_MS = 86_400_000;

/** What a finding shows about whether the advice worked. */
export interface FindingOutcomeView {
  verdict: OutcomeRecord['verdict'];
  action: OutcomeAction;
  summary: string | null;
  doneOn: string;
  reviewOn: string;
  measuredAt: string | null;
  before: { window: OutcomeSnapshot['window']; values: OutcomeSnapshot['values']; currency: string | null };
  after: { window: OutcomeSnapshot['window']; values: OutcomeSnapshot['values']; currency: string | null } | null;
  /** Set when the two sides count sales differently: no change may be worked out between them. */
  changeUnknownReason?: 'TAX_RULE_CHANGED';
}

export function outcomeView(record: OutcomeRecord): FindingOutcomeView {
  const side = (snapshot: OutcomeSnapshot) => ({ window: snapshot.window, values: snapshot.values, currency: snapshot.currency });
  return {
    verdict: record.verdict,
    action: record.action,
    summary: record.summary,
    doneOn: record.doneOn,
    reviewOn: record.reviewOn,
    measuredAt: record.measuredAt ? record.measuredAt.toISOString() : null,
    before: side(record.baseline),
    after: record.result ? side(record.result) : null,
    ...(record.result && record.action !== 'RESTOCK' && taxRuleChanged(record.baseline, record.result) ? { changeUnknownReason: 'TAX_RULE_CHANGED' as const } : {}),
  };
}

const emptySnapshot = (window: OutcomeSnapshot['window'], caveat: string): OutcomeSnapshot => ({ window, currency: null, values: {}, caveats: [caveat] });

/**
 * Remembers what a decision looked like when the merchant marked it Done, and checks later whether it worked (AHM-254).
 * Advice only: it reads numbers, it never acts on a platform. A module that owns the numbers registers a measurer for its actions.
 */
export class FindingOutcomeService {
  private readonly measurers = new Map<OutcomeAction, OutcomeMeasurer>();

  constructor(
    private readonly repository: FindingOutcomeRepository = new FindingOutcomeRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  registerMeasurer(measurer: OutcomeMeasurer): this {
    for (const action of measurer.actions) this.measurers.set(action, measurer);
    return this;
  }

  /** Called when a finding is marked Done. Does nothing for other actions, or when a review is already waiting. */
  async recordDone(storeId: string, finding: { findingRowId: string; decision: FindingDecision | null }, doneAt: Date = this.now()): Promise<OutcomeRecord | null> {
    const decision = finding.decision;
    if (!decision || !isOutcomeAction(decision.action)) return null;
    const action = decision.action;
    const measurer = this.measurers.get(action);
    if (!measurer) return null;
    const pending = await this.repository.pendingFor(finding.findingRowId);
    if (pending) return pending;

    const timezone = (await this.repository.storeTimezone(storeId)) ?? 'UTC';
    const doneOn = storeDate(doneAt, timezone);
    const windows = outcomeWindows(doneOn, decision.reviewAfterDays);
    const target: OutcomeTarget = { type: decision.target.type, id: decision.target.id, name: decision.target.name };
    let baseline: OutcomeSnapshot;
    try {
      baseline = await measurer.snapshot({ storeId, action, target, window: windows.before, doneOn, now: doneAt });
    } catch (error) {
      // The status change must not fail because the numbers could not be read. The review will say it could not be judged.
      logger.warn({ err: error, storeId, action }, 'Could not read the numbers before a decision; the review will be inconclusive');
      baseline = emptySnapshot(windows.before, 'The numbers before the decision could not be read.');
    }
    const { record } = await this.repository.createIfNonePending({ storeId, findingRowId: finding.findingRowId, action, target, doneOn, windowDays: windows.days, reviewOn: windows.reviewOn, doneAt, baseline });
    return record;
  }

  /** Daily job: reads the numbers for every decision whose review day has passed and writes the verdict. Returns how many were closed. */
  async processDue(limit = 50): Promise<number> {
    const now = this.now();
    const due = await this.repository.due(now.toISOString().slice(0, 10), limit);
    let closed = 0;
    for (const record of due) {
      try {
        if (await this.review(record, now)) closed += 1;
      } catch (error) {
        logger.error({ err: error, outcomeId: record.id }, 'Outcome review failed; will retry on the next run');
      }
    }
    return closed;
  }

  private async review(record: OutcomeRecord, now: Date): Promise<boolean> {
    const timezone = (await this.repository.storeTimezone(record.storeId)) ?? 'UTC';
    const today = storeDate(now, timezone);
    if (today < record.reviewOn) return false;
    const after = { from: addDateDays(record.doneOn, 1), to: addDateDays(record.doneOn, record.windowDays) };
    const measurer = this.measurers.get(record.action);
    if (!measurer) return false;

    let result: OutcomeSnapshot;
    try {
      result = await measurer.snapshot({ storeId: record.storeId, action: record.action, target: record.target, window: after, doneOn: record.doneOn, now });
    } catch (error) {
      if (today <= addDateDays(record.reviewOn, GIVE_UP_AFTER_DAYS)) throw error;
      await this.repository.complete(record.id, { verdict: 'INCONCLUSIVE', summary: 'The numbers after the decision could not be read.', note: 'The numbers could not be read for two weeks after the review day.', result: null, measuredAt: now });
      return true;
    }

    // Another decision on the same target inside the window changes the comparison, whichever way it went.
    const reviewEnd = new Date(record.doneAt.getTime() + (record.windowDays + 1) * DAY_MS);
    const others = await this.repository.otherDoneOnTarget(record, record.doneAt, reviewEnd);
    const caveats = [...result.caveats, ...(others > 0 ? ['another decision on the same target was marked done in this period, so the two cannot be told apart.'] : [])];
    const judged = judgeOutcome(record.action, record.target, record.baseline, { ...result, caveats });
    await this.repository.complete(record.id, { verdict: judged.verdict, summary: judged.summary, note: judged.note, result: { ...result, caveats }, measuredAt: now });
    return true;
  }

  /** The only proof there is that advice works in this store: what was measured after it was followed. */
  async trackRecord(storeId: string) {
    const count = await this.repository.countByVerdict(storeId);
    return { done: count.PENDING + count.WORKED + count.DID_NOT_WORK + count.INCONCLUSIVE, waiting: count.PENDING, worked: count.WORKED, didNotWork: count.DID_NOT_WORK, unclear: count.INCONCLUSIVE };
  }

  /** The newest outcome for each finding key, as the finding shows it. */
  async forKeys(storeId: string, keys: readonly string[]): Promise<Map<string, FindingOutcomeView>> {
    const records = await this.repository.latestByKeys(storeId, keys);
    return new Map([...records].map(([key, record]) => [key, outcomeView(record)]));
  }
}

export const findingOutcomeService = new FindingOutcomeService();
