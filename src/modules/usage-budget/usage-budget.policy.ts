import { addDateDays, startOfStoreDate, storeDate } from '../intelligence/intelligence.dates.js';

/*
 * Provider API-read budget policy (AHM-41..46, SYNC-01..07, SYNC-12..14).
 * Pure decision logic; persistence of the ledger is a separate layer.
 * This budget meters provider response payload bytes only. It is distinct from
 * Supabase plan usage (SYNC-13), which stays Unknown until official telemetry exists.
 */

const MB = 1024 * 1024;
export const STORE_DAILY_BUDGET_BYTES = 100 * MB; // SYNC-01
export const INTEGRATION_DAILY_CAP_BYTES = 25 * MB; // SYNC-02
export const WEBHOOK_RECONCILIATION_RESERVE_BYTES = 10 * MB; // SYNC-05
export const STALE_AFTER_MS = 26 * 3_600_000; // SYNC-12

export type ReadPurpose = 'SCHEDULED_SYNC' | 'WEBHOOK_RECONCILIATION';
export type DenyReason = 'INTEGRATION_CAP' | 'STORE_CAP' | 'WEBHOOK_RESERVE';

export interface BudgetUsage {
  storeBytes: number;
  integrationBytes: number;
}

export interface AdmissionRequest extends BudgetUsage {
  purpose: ReadPurpose;
  estimatedBytes: number;
  now: Date;
  timeZone: string;
}

export type AdmissionDecision =
  { admit: true } | { admit: false; reason: DenyReason; resumeAt: Date };

/** The store-local budget day (SYNC-07). Resets at store-local midnight, not at the 03:00 sync. */
export function budgetDay(now: Date, timeZone: string): string {
  return storeDate(now, timeZone);
}

/** Next store-local midnight: when a paused integration may resume (AHM-43). */
export function budgetResetAt(now: Date, timeZone: string): Date {
  return startOfStoreDate(addDateDays(budgetDay(now, timeZone), 1), timeZone);
}

/**
 * Decide whether a provider read may start.
 * - An integration never exceeds its own hard cap, and only that integration pauses (SYNC-02, SYNC-04).
 * - Unused store budget is shared across integrations up to each cap (SYNC-03).
 * - Scheduled syncs cannot consume the webhook-reconciliation reserve; webhook reconciliation may,
 *   but never exceeds the store-wide cap (SYNC-05).
 * Durable webhook receive/verify/queue is never throttled here (SYNC-06, SYNC-14); only provider reads are.
 */
export function admitProviderRead(request: AdmissionRequest): AdmissionDecision {
  const resumeAt = budgetResetAt(request.now, request.timeZone);
  const bytes = Math.max(0, request.estimatedBytes);

  if (request.integrationBytes + bytes > INTEGRATION_DAILY_CAP_BYTES)
    return { admit: false, reason: 'INTEGRATION_CAP', resumeAt };

  if (request.storeBytes + bytes > STORE_DAILY_BUDGET_BYTES)
    return { admit: false, reason: 'STORE_CAP', resumeAt };

  if (
    request.purpose === 'SCHEDULED_SYNC' &&
    request.storeBytes + bytes > STORE_DAILY_BUDGET_BYTES - WEBHOOK_RECONCILIATION_RESERVE_BYTES
  )
    return { admit: false, reason: 'WEBHOOK_RESERVE', resumeAt };

  return { admit: true };
}

/** Bytes charged for a provider response. Charge the integration that made the call (AHM-42). */
export function responseBytes(body: string | Uint8Array | null | undefined): number {
  if (body === null || body === undefined) return 0;
  return typeof body === 'string' ? new TextEncoder().encode(body).byteLength : body.byteLength;
}

export type Freshness = 'FRESH' | 'STALE' | 'NEVER_SYNCED';

export interface SyncHealth {
  freshness: Freshness;
  lastSuccessAt: Date | null;
  /** Dependent recommendations are suppressed when data is stale or never synced (SYNC-12). */
  suppressRecommendations: boolean;
}

/** Stale after 26 hours since the last successful sync. */
export function syncHealth(lastSuccessAt: Date | null, now: Date): SyncHealth {
  if (!lastSuccessAt) {
    return { freshness: 'NEVER_SYNCED', lastSuccessAt: null, suppressRecommendations: true };
  }
  const stale = now.getTime() - lastSuccessAt.getTime() > STALE_AFTER_MS;
  return {
    freshness: stale ? 'STALE' : 'FRESH',
    lastSuccessAt,
    suppressRecommendations: stale,
  };
}

/** Supabase plan usage is Unknown until official telemetry exists (AHM-46, SYNC-13). Never zero. */
export interface SupabaseUsageReading {
  status: 'UNKNOWN';
  databaseBytes: null;
  storageBytes: null;
  egressBytes: null;
  reason: 'NO_OFFICIAL_TELEMETRY';
}

export function supabaseUsageUnknown(): SupabaseUsageReading {
  return {
    status: 'UNKNOWN',
    databaseBytes: null,
    storageBytes: null,
    egressBytes: null,
    reason: 'NO_OFFICIAL_TELEMETRY',
  };
}
