import { AsyncLocalStorage } from 'node:async_hooks';

import { AppError } from '../../errors/app-error.js';
import { logger } from '../../lib/logger.js';
import {
  admitProviderRead,
  budgetDay,
  responseBytes,
  supabaseUsageUnknown,
  type ReadPurpose,
} from './usage-budget.policy.js';
import { UsageBudgetRepository } from './usage-budget.repository.js';

/**
 * When an error means "paused until the daily budget resets", returns when work may resume.
 * Queues use it to wait for the reset instead of burning retry attempts and losing the work.
 */
export function budgetPauseResumeAt(error: unknown): Date | null {
  if (!(error instanceof AppError) || error.code !== 'PROVIDER_BUDGET_PAUSED') return null;
  const raw = (error.details as { resumeAt?: unknown } | undefined)?.resumeAt;
  const at = typeof raw === 'string' ? new Date(raw) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}

const purposeStore = new AsyncLocalStorage<ReadPurpose>();

/** Reads made while reconciling a webhook may use the reserved capacity (SYNC-05). */
export function runAsWebhookReconciliation<T>(fn: () => Promise<T>): Promise<T> {
  return purposeStore.run('WEBHOOK_RECONCILIATION', fn);
}

export class UsageBudgetService {
  constructor(private readonly repository: UsageBudgetRepository) {}

  /**
   * Throws a 429 when this integration or the store is out of budget. Only provider reads are
   * gated; webhook receipt is never throttled here. Bookkeeping errors fail open so a ledger
   * problem cannot stop syncs (the read is simply not charged).
   */
  async assertAdmitted(storeId: string, provider: string, estimatedBytes = 0): Promise<void> {
    let decision;
    try {
      const timeZone = await this.repository.storeTimezone(storeId);
      if (!timeZone) return;
      const now = new Date();
      const usage = await this.repository.usage(storeId, budgetDay(now, timeZone), provider);
      decision = admitProviderRead({
        ...usage,
        purpose: purposeStore.getStore() ?? 'SCHEDULED_SYNC',
        estimatedBytes,
        now,
        timeZone,
      });
    } catch (err) {
      logger.warn({ err }, 'Usage budget check failed; allowing the provider read');
      return;
    }
    if (!decision.admit) {
      throw new AppError(
        'Provider reads are paused until the daily budget resets',
        429,
        'PROVIDER_BUDGET_PAUSED',
        {
          provider,
          reason: decision.reason,
          resumeAt: decision.resumeAt.toISOString(),
        },
      );
    }
  }

  /** Charges the integration that made the call with the bytes the provider returned. */
  async record(storeId: string, provider: string, body: string | Uint8Array | null): Promise<void> {
    const bytes = responseBytes(body);
    if (bytes === 0) return;
    try {
      const timeZone = await this.repository.storeTimezone(storeId);
      if (!timeZone) return;
      await this.repository.record(
        storeId,
        provider,
        budgetDay(new Date(), timeZone),
        bytes,
        purposeStore.getStore() === 'WEBHOOK_RECONCILIATION'
          ? 'WEBHOOK_RECONCILIATION'
          : 'PROVIDER_READ',
      );
    } catch (err) {
      logger.warn({ err }, 'Could not record provider response bytes');
    }
  }

  async todayByProvider(storeId: string) {
    const timeZone = (await this.repository.storeTimezone(storeId)) ?? 'UTC';
    return {
      day: budgetDay(new Date(), timeZone),
      providers: await this.repository.usageByProvider(storeId, budgetDay(new Date(), timeZone)),
      supabase: supabaseUsageUnknown(),
    };
  }
}

export const usageBudgetService = new UsageBudgetService(new UsageBudgetRepository());
