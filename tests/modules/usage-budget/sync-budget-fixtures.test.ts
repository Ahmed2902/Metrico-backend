import { describe, expect, it } from 'vitest';

import {
  admitProviderRead,
  budgetDay,
  budgetResetAt,
  supabaseUsageUnknown,
  syncHealth,
} from '../../../src/modules/usage-budget/usage-budget.policy.js';
import {
  FXT_SYNC_001,
  FXT_SYNC_001_DAYS,
  FXT_SYNC_001_STALE,
} from '../../fixtures/sync-budget.js';

const MB = 1024 * 1024;
const all = [...FXT_SYNC_001, ...FXT_SYNC_001_DAYS, ...FXT_SYNC_001_STALE];

describe('FXT-SYNC-001', () => {
  it('has unique ids and exact rule ids', () => {
    expect(new Set(all.map((f) => f.fixtureId)).size).toBe(all.length);
    for (const f of all) {
      expect(f.sourceLabel).toMatch(/^synthetic /);
      for (const id of f.decisionIds) expect(id).toMatch(/^SYNC-\d{2}$/);
    }
  });

  describe.each(FXT_SYNC_001)('$fixtureId', (f) => {
    it('admits or pauses as expected', () => {
      const decision = admitProviderRead({
        purpose: f.purpose,
        storeBytes: f.storeMb * MB,
        integrationBytes: f.integrationMb * MB,
        estimatedBytes: f.requestMb * MB,
        now: new Date('2026-01-15T10:00:00Z'),
        timeZone: 'Africa/Cairo',
      });
      expect(decision.admit).toBe(f.expected.admit);
      if (!f.expected.admit && !decision.admit) expect(decision.reason).toBe(f.expected.reason);
    });
  });

  describe.each(FXT_SYNC_001_DAYS)('$fixtureId', (f) => {
    it('rolls the budget day at store-local midnight', () => {
      const now = new Date(f.now);
      expect(budgetDay(now, f.timeZone)).toBe(f.expectedBudgetDay);
      expect(budgetResetAt(now, f.timeZone).toISOString()).toBe(f.expectedResetAt);
    });
  });

  describe.each(FXT_SYNC_001_STALE)('$fixtureId', (f) => {
    it('classifies freshness at the 26-hour boundary', () => {
      const now = new Date('2026-01-15T12:00:00Z');
      const last = f.hoursSinceSuccess === null ? null : new Date(now.getTime() - f.hoursSinceSuccess * 3_600_000);
      const health = syncHealth(last, now);
      expect(health.freshness).toBe(f.expectedFreshness);
      expect(health.suppressRecommendations).toBe(f.expectedSuppress);
    });
  });

  it('keeps Supabase usage Unknown, never zero (SYNC-13)', () => {
    const usage = supabaseUsageUnknown();
    expect(usage.status).toBe('UNKNOWN');
    expect(usage.databaseBytes).toBeNull();
    expect(usage.egressBytes).toBeNull();
  });
});
