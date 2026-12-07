import { describe, expect, it } from 'vitest';

import { effectiveStatus, statusChangeSchema, validateSnooze } from '../../../../src/modules/intelligence/findings/finding-status.js';

const now = new Date('2026-12-10T10:00:00Z');

describe('finding status (AHM-176)', () => {
  it('shows a cleared finding as resolved whatever a person did', () => {
    for (const userStatus of ['NEW', 'SEEN', 'DONE', 'DISMISSED', 'SNOOZED'] as const) {
      expect(effectiveStatus({ status: 'CLEARED', userStatus, snoozedUntil: null }, now)).toBe('RESOLVED');
    }
  });

  it('keeps a snooze until its date, then brings the finding back as new', () => {
    expect(effectiveStatus({ status: 'ACTIVE', userStatus: 'SNOOZED', snoozedUntil: '2026-12-11T00:00:00Z' }, now)).toBe('SNOOZED');
    expect(effectiveStatus({ status: 'ACTIVE', userStatus: 'SNOOZED', snoozedUntil: '2026-12-10T10:00:00Z' }, now)).toBe('NEW');
    expect(effectiveStatus({ status: 'ACTIVE', userStatus: 'SNOOZED', snoozedUntil: null }, now)).toBe('NEW');
  });

  it('passes the other statuses through', () => {
    for (const userStatus of ['NEW', 'SEEN', 'DONE', 'DISMISSED'] as const) expect(effectiveStatus({ status: 'ACTIVE', userStatus, snoozedUntil: null }, now)).toBe(userStatus);
  });

  it('needs a reason to dismiss and a date to snooze, and refuses them elsewhere', () => {
    expect(statusChangeSchema.safeParse({ status: 'DISMISSED' }).success).toBe(false);
    expect(statusChangeSchema.safeParse({ status: 'DISMISSED', reason: 'NOT_RELEVANT' }).success).toBe(true);
    expect(statusChangeSchema.safeParse({ status: 'DONE', reason: 'NOT_RELEVANT' }).success).toBe(false);
    expect(statusChangeSchema.safeParse({ status: 'SNOOZED' }).success).toBe(false);
    expect(statusChangeSchema.safeParse({ status: 'SNOOZED', snoozedUntil: '2026-12-20T00:00:00Z' }).success).toBe(true);
    expect(statusChangeSchema.safeParse({ status: 'SEEN', snoozedUntil: '2026-12-20T00:00:00Z' }).success).toBe(false);
    expect(statusChangeSchema.safeParse({ status: 'RESOLVED' }).success).toBe(false);
    expect(statusChangeSchema.safeParse({ status: 'DONE', extra: 1 }).success).toBe(false);
  });

  it('limits how far a snooze can reach', () => {
    expect(validateSnooze(new Date('2026-12-10T09:00:00Z'), now)).toMatch(/future/);
    expect(validateSnooze(new Date('2026-12-20T00:00:00Z'), now)).toBeNull();
    expect(validateSnooze(new Date('2028-01-01T00:00:00Z'), now)).toMatch(/at most 365/);
  });
});
