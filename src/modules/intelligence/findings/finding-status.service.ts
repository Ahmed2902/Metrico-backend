import { AppError } from '../../../errors/app-error.js';
import { logger } from '../../../lib/logger.js';
import { effectiveStatus, validateSnooze, type StatusChange } from './finding-status.js';
import { FindingsRepository } from './findings.repository.js';
import { findingOutcomeService, type FindingOutcomeService } from './outcome.service.js';

/** Who did what to a finding, and when. Every change is audited and scoped to the store. */
export class FindingStatusService {
  constructor(
    private readonly repository: FindingsRepository = new FindingsRepository(),
    private readonly now: () => Date = () => new Date(),
    private readonly outcomes: Pick<FindingOutcomeService, 'recordDone'> = findingOutcomeService,
  ) {}

  async change(storeId: string, findingId: string, change: StatusChange, actorUserId: string | null) {
    const now = this.now();
    const current = await this.repository.get(storeId, findingId);
    if (!current) throw new AppError('Finding not found', 404, 'FINDING_NOT_FOUND');
    // A finding that cleared by itself is history. Nothing is left to act on.
    if (current.status === 'CLEARED') throw new AppError('This finding was resolved by itself and can no longer be changed', 409, 'FINDING_RESOLVED');
    const snoozedUntil = change.snoozedUntil ? new Date(change.snoozedUntil) : undefined;
    if (snoozedUntil) {
      const problem = validateSnooze(snoozedUntil, now);
      if (problem) throw new AppError(problem, 400, 'FINDING_SNOOZE_INVALID');
    }
    const result = await this.repository.setStatus(storeId, findingId, { status: change.status, reason: change.reason, note: change.note, snoozedUntil }, actorUserId, now);
    if (!result) throw new AppError('Finding not found', 404, 'FINDING_NOT_FOUND');
    // A cut, scale or restock marked Done is measured again after its review date (AHM-254). Never blocks the status change.
    if (change.status === 'DONE' && result.before !== 'DONE' && result.rowId) {
      await this.outcomes.recordDone(storeId, { findingRowId: result.rowId, decision: result.after.decision ?? null }, now).catch((error: unknown) => logger.warn({ err: error, storeId, findingId }, 'Could not record the baseline for a done decision'));
    }
    return { finding: result.after, status: effectiveStatus(result.after, now), previousStatus: result.before };
  }

  events(storeId: string, findingId: string) {
    return this.repository.events(storeId, findingId);
  }

  dismissCourierPrompt(storeId: string, actorUserId: string | null) {
    return this.repository.dismissCourierPrompt(storeId, actorUserId, this.now());
  }

  courierPromptDismissed(storeId: string) {
    return this.repository.courierPromptDismissed(storeId);
  }
}

export const findingStatusService = new FindingStatusService();
