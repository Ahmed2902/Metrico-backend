import { z } from 'zod';

/** What the merchant sees. RESOLVED is never stored: it means the finding cleared by itself. */
export type EffectiveStatus = 'NEW' | 'SEEN' | 'DONE' | 'DISMISSED' | 'SNOOZED' | 'RESOLVED';
export const EFFECTIVE_STATUSES: readonly EffectiveStatus[] = ['NEW', 'SEEN', 'DONE', 'DISMISSED', 'SNOOZED', 'RESOLVED'];
export type UserStatus = 'NEW' | 'SEEN' | 'DONE' | 'DISMISSED' | 'SNOOZED';
export const DISMISS_REASONS = ['NOT_RELEVANT', 'ALREADY_HANDLED', 'DISAGREE', 'OTHER'] as const;
export type DismissReason = (typeof DISMISS_REASONS)[number];

const DAY_MS = 86_400_000;
export const MAX_SNOOZE_DAYS = 365;

export function effectiveStatus(row: { status: 'ACTIVE' | 'CLEARED'; userStatus: UserStatus; snoozedUntil: Date | string | null }, now: Date): EffectiveStatus {
  if (row.status === 'CLEARED') return 'RESOLVED';
  if (row.userStatus === 'SNOOZED') {
    const until = row.snoozedUntil ? new Date(row.snoozedUntil) : null;
    // A snooze that has run out brings the finding back as new.
    return until && until.getTime() > now.getTime() ? 'SNOOZED' : 'NEW';
  }
  return row.userStatus;
}

/** What a person may set. Resolved is system-only, and a finding stays New until someone acts on it. */
export const statusChangeSchema = z
  .object({
    status: z.enum(['NEW', 'SEEN', 'DONE', 'DISMISSED', 'SNOOZED']),
    reason: z.enum(DISMISS_REASONS).optional(),
    note: z.string().trim().max(300).optional(),
    snoozedUntil: z.iso.datetime().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.status === 'DISMISSED' && !value.reason) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Say why you are dismissing this' });
    if (value.status !== 'DISMISSED' && value.reason) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'A reason is only for dismissing' });
    if (value.status === 'SNOOZED' && !value.snoozedUntil) ctx.addIssue({ code: 'custom', path: ['snoozedUntil'], message: 'Say until when' });
    if (value.status !== 'SNOOZED' && value.snoozedUntil) ctx.addIssue({ code: 'custom', path: ['snoozedUntil'], message: 'A date is only for snoozing' });
  });
export type StatusChange = z.infer<typeof statusChangeSchema>;

export function validateSnooze(until: Date, now: Date): string | null {
  if (until.getTime() <= now.getTime()) return 'Snooze until a date in the future';
  if (until.getTime() > now.getTime() + MAX_SNOOZE_DAYS * DAY_MS) return `Snooze for at most ${MAX_SNOOZE_DAYS} days`;
  return null;
}
