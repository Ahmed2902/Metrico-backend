import { describe, expect, it } from 'vitest';
import {
  INTEGRATION_DAILY_CAP_BYTES,
  STORE_DAILY_BUDGET_BYTES,
  WEBHOOK_RECONCILIATION_RESERVE_BYTES,
  admitProviderRead,
  budgetDay,
  budgetResetAt,
  responseBytes,
  supabaseUsageUnknown,
  syncHealth,
} from '../../../src/modules/usage-budget/usage-budget.policy.js';

const MB = 1024 * 1024;
const tz = 'Africa/Cairo';
const now = new Date('2026-12-02T10:00:00Z');
const req = (o: Partial<Parameters<typeof admitProviderRead>[0]> = {}) =>
  admitProviderRead({
    purpose: 'SCHEDULED_SYNC',
    estimatedBytes: MB,
    storeBytes: 0,
    integrationBytes: 0,
    now,
    timeZone: tz,
    ...o,
  });

describe('usage budget admission', () => {
  it('uses the documented limits', () => {
    expect(STORE_DAILY_BUDGET_BYTES).toBe(100 * MB);
    expect(INTEGRATION_DAILY_CAP_BYTES).toBe(25 * MB);
    expect(WEBHOOK_RECONCILIATION_RESERVE_BYTES).toBe(10 * MB);
  });

  it('admits reads under every limit', () => {
    expect(req()).toEqual({ admit: true });
  });

  it('pauses only the integration at its own cap while others keep using the shared store budget', () => {
    const atCap = req({ integrationBytes: 25 * MB, storeBytes: 25 * MB });
    expect(atCap).toMatchObject({ admit: false, reason: 'INTEGRATION_CAP' });
    expect(req({ integrationBytes: 0, storeBytes: 25 * MB })).toEqual({ admit: true });
  });

  it('never lets an integration exceed its hard cap even with unused store budget', () => {
    expect(req({ integrationBytes: 24.5 * MB, estimatedBytes: MB })).toMatchObject({
      reason: 'INTEGRATION_CAP',
    });
  });

  it('keeps the webhook reserve away from scheduled syncs but allows webhook reconciliation', () => {
    const storeBytes = 91 * MB;
    expect(req({ storeBytes })).toMatchObject({ admit: false, reason: 'WEBHOOK_RESERVE' });
    expect(req({ storeBytes, purpose: 'WEBHOOK_RECONCILIATION' })).toEqual({ admit: true });
  });

  it('webhook reconciliation cannot bypass the store-wide cap', () => {
    const decision = req({ storeBytes: 100 * MB, purpose: 'WEBHOOK_RECONCILIATION' });
    expect(decision).toMatchObject({ admit: false, reason: 'STORE_CAP' });
  });

  it('resumes at the next store-local midnight, not at the 03:00 sync', () => {
    expect(budgetDay(now, tz)).toBe('2026-12-02');
    const decision = req({ integrationBytes: 25 * MB });
    expect(decision.admit === false && decision.resumeAt.toISOString()).toBe(
      '2026-12-02T22:00:00.000Z',
    );
    expect(budgetResetAt(new Date('2026-12-02T22:30:00Z'), tz).toISOString()).toBe(
      '2026-12-03T22:00:00.000Z',
    );
  });
});

describe('metering and health', () => {
  it('meters UTF-8 response bytes and treats missing bodies as zero bytes read', () => {
    expect(responseBytes('abc')).toBe(3);
    expect(responseBytes('é')).toBe(2);
    expect(responseBytes(new Uint8Array(10))).toBe(10);
    expect(responseBytes(null)).toBe(0);
  });

  it('marks data stale only after 26 hours and suppresses dependent recommendations', () => {
    const last = new Date('2026-12-01T08:00:00Z');
    expect(syncHealth(last, new Date('2026-12-02T10:00:00Z')).freshness).toBe('FRESH'); // exactly 26h
    const stale = syncHealth(last, new Date('2026-12-02T10:00:01Z'));
    expect(stale).toMatchObject({ freshness: 'STALE', suppressRecommendations: true });
    expect(syncHealth(null, now)).toMatchObject({
      freshness: 'NEVER_SYNCED',
      suppressRecommendations: true,
    });
  });

  it('represents Supabase usage as Unknown, never zero', () => {
    const usage = supabaseUsageUnknown();
    expect(usage.status).toBe('UNKNOWN');
    expect(usage.databaseBytes).toBeNull();
    expect(usage.egressBytes).toBeNull();
  });
});
