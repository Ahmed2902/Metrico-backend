import { randomUUID } from 'node:crypto';

import { Prisma } from '../../../generated/prisma/client.js';
import { nextDailySyncInstant } from '../../../lib/store-dates.js';
import { prisma } from '../../../lib/prisma.js';
import type { DismissReason, UserStatus } from './finding-status.js';
import type { CourierMode, Finding, FindingArea } from './finding.types.js';

export type StoredFinding = Finding & {
  status: 'ACTIVE' | 'CLEARED';
  clearedAt: string | null;
  userStatus: UserStatus;
  dismissReason: DismissReason | null;
  statusNote: string | null;
  snoozedUntil: string | null;
  statusChangedAt: string | null;
  statusChangedByUserId: string | null;
};
export type StatusEvent = { id: string; fromStatus: UserStatus; toStatus: UserStatus; reason: DismissReason | null; note: string | null; snoozedUntil: string | null; actorUserId: string | null; createdAt: string };

function toStored(row: Prisma.FindingGetPayload<object>): StoredFinding {
  return {
    ...(row.payload as unknown as Finding),
    // Rows stored before decisions existed have no field.
    decision: (row.payload as unknown as Partial<Finding>).decision ?? null,
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    status: row.status,
    clearedAt: row.clearedAt ? row.clearedAt.toISOString() : null,
    userStatus: row.userStatus,
    dismissReason: row.dismissReason,
    statusNote: row.statusNote,
    snoozedUntil: row.snoozedUntil ? row.snoozedUntil.toISOString() : null,
    statusChangedAt: row.statusChangedAt ? row.statusChangedAt.toISOString() : null,
    statusChangedByUserId: row.statusChangedByUserId,
  };
}

const asInput = (value: unknown) => value as Prisma.InputJsonValue;

export class FindingsRepository {
  async courierMode(storeId: string): Promise<CourierMode> {
    const connection = await prisma.courierConnection.findFirst({ where: { storeId, provider: 'BOSTA', status: 'ACTIVE' }, select: { id: true } });
    return connection ? 'bosta' : 'none';
  }

  /**
   * Writes one generation. A finding seen again keeps its first-seen time and is reopened if it had cleared.
   * A previously active finding that this generation did not produce is cleared, not deleted.
   */
  async sync(storeId: string, findings: Finding[], now: Date): Promise<{ created: number; updated: number; cleared: number }> {
    return prisma.$transaction(async (tx) => {
      const keys = findings.map((f) => f.id);
      const existing = new Map((await tx.finding.findMany({ where: { storeId, key: { in: keys } }, select: { id: true, key: true, firstSeenAt: true, status: true, userStatus: true } })).map((r) => [r.key, r]));
      let created = 0;
      let updated = 0;
      for (const finding of findings) {
        const previous = existing.get(finding.id);
        const firstSeenAt = previous?.firstSeenAt ?? now;
        const payload = { ...finding, firstSeenAt: firstSeenAt.toISOString(), lastSeenAt: now.toISOString() };
        const row = { ruleId: finding.ruleId, area: finding.area as FindingArea, subjectType: finding.subject.type, subjectId: finding.subject.id ?? '', payload: asInput(payload), lastSeenAt: now, status: 'ACTIVE' as const, clearedAt: null };
        if (previous) {
          // A done finding that comes back is a new problem again. A dismissed or snoozed one stays as the person left it.
          const reopen = previous.status === 'CLEARED' && previous.userStatus === 'DONE';
          await tx.finding.update({ where: { storeId_key: { storeId, key: finding.id } }, data: { ...row, ...(reopen ? { userStatus: 'NEW' as const, statusChangedAt: now, statusChangedByUserId: null, statusNote: null } : {}) } });
          if (reopen) await tx.findingStatusEvent.create({ data: { storeId, findingId: previous.id, fromStatus: 'DONE', toStatus: 'NEW', actorUserId: null, note: 'The condition came back.', createdAt: now } });
          updated++;
        } else {
          await tx.finding.create({ data: { storeId, key: finding.id, firstSeenAt: now, ...row } });
          created++;
        }
      }
      const cleared = await tx.finding.updateMany({ where: { storeId, status: 'ACTIVE', key: { notIn: keys } }, data: { status: 'CLEARED', clearedAt: now } });
      return { created, updated, cleared: cleared.count };
    });
  }

  async list(storeId: string, filter: { area?: FindingArea; status?: 'ACTIVE' | 'CLEARED' | 'ALL' } = {}): Promise<StoredFinding[]> {
    const status = filter.status ?? 'ACTIVE';
    const rows = await prisma.finding.findMany({
      where: { storeId, ...(filter.area ? { area: filter.area } : {}), ...(status === 'ALL' ? {} : { status }) },
      orderBy: [{ lastSeenAt: 'desc' }, { key: 'asc' }],
    });
    return rows.map(toStored);
  }

  async get(storeId: string, key: string): Promise<StoredFinding | null> {
    const row = await prisma.finding.findUnique({ where: { storeId_key: { storeId, key } } });
    return row ? toStored(row) : null;
  }

  async events(storeId: string, key: string, limit = 50): Promise<StatusEvent[]> {
    const finding = await prisma.finding.findUnique({ where: { storeId_key: { storeId, key } }, select: { id: true } });
    if (!finding) return [];
    const rows = await prisma.findingStatusEvent.findMany({ where: { storeId, findingId: finding.id }, orderBy: { createdAt: 'desc' }, take: limit });
    return rows.map((r) => ({ id: r.id, fromStatus: r.fromStatus, toStatus: r.toStatus, reason: r.reason, note: r.note, snoozedUntil: r.snoozedUntil ? r.snoozedUntil.toISOString() : null, actorUserId: r.actorUserId, createdAt: r.createdAt.toISOString() }));
  }

  /** Sets the status and writes the audit row in one transaction. Returns null when the finding is not in this store. */
  async setStatus(storeId: string, key: string, change: { status: UserStatus; reason?: DismissReason; note?: string; snoozedUntil?: Date }, actorUserId: string | null, now: Date): Promise<{ before: UserStatus; after: StoredFinding; rowId: string } | null> {
    return prisma.$transaction(async (tx) => {
      const current = await tx.finding.findUnique({ where: { storeId_key: { storeId, key } } });
      if (!current) return null;
      const updated = await tx.finding.update({
        where: { id: current.id },
        data: { userStatus: change.status, dismissReason: change.status === 'DISMISSED' ? (change.reason ?? null) : null, statusNote: change.note ?? null, snoozedUntil: change.status === 'SNOOZED' ? (change.snoozedUntil ?? null) : null, statusChangedAt: now, statusChangedByUserId: actorUserId },
      });
      await tx.findingStatusEvent.create({ data: { storeId, findingId: current.id, fromStatus: current.userStatus, toStatus: change.status, reason: change.status === 'DISMISSED' ? (change.reason ?? null) : null, note: change.note ?? null, snoozedUntil: change.status === 'SNOOZED' ? (change.snoozedUntil ?? null) : null, actorUserId, createdAt: now } });
      return { before: current.userStatus, after: toStored(updated), rowId: current.id };
    });
  }

  async courierPromptDismissed(storeId: string): Promise<boolean> {
    return Boolean((await prisma.findingGeneration.findUnique({ where: { storeId }, select: { courierPromptDismissedAt: true } }))?.courierPromptDismissedAt);
  }

  async dismissCourierPrompt(storeId: string, userId: string | null, now: Date): Promise<void> {
    await prisma.findingGeneration.upsert({ where: { storeId }, create: { storeId, courierPromptDismissedAt: now, courierPromptDismissedByUserId: userId }, update: { courierPromptDismissedAt: now, courierPromptDismissedByUserId: userId } });
  }

  /**
   * Gives every store a schedule row and every row a daily time. The first run is the store's next 03:00.
   * A row can exist without one because the sync trigger creates it to record a recompute request.
   */
  async ensureStates(now: Date, limit = 200): Promise<number> {
    const missing = await prisma.store.findMany({ where: { findingGeneration: null }, select: { id: true, ianaTimezone: true }, take: limit });
    if (missing.length > 0) {
      await prisma.findingGeneration.createMany({
        data: missing.map((s) => ({ storeId: s.id, nextDailyAt: nextDailySyncInstant(now, s.ianaTimezone) })),
        skipDuplicates: true,
      });
    }
    const unscheduled = await prisma.findingGeneration.findMany({ where: { nextDailyAt: null }, select: { storeId: true, store: { select: { ianaTimezone: true } } }, take: limit });
    for (const row of unscheduled) {
      await prisma.findingGeneration.updateMany({ where: { storeId: row.storeId, nextDailyAt: null }, data: { nextDailyAt: nextDailySyncInstant(now, row.store.ianaTimezone) } });
    }
    return missing.length + unscheduled.length;
  }

  /** Where finding generation stands for a store; null when no row exists yet. */
  async generationState(storeId: string): Promise<{ status: string; lastSucceededAt: Date | null; requestedAt: Date | null } | null> {
    return prisma.findingGeneration.findUnique({ where: { storeId }, select: { status: true, lastSucceededAt: true, requestedAt: true } });
  }

  /** Records a finished run without a worker claim, for a store that is generated once and never scheduled (the demo). */
  async markGenerated(storeId: string, now: Date, findingCount: number): Promise<void> {
    const data = { status: 'IDLE' as const, lastSucceededAt: now, lastFindingCount: findingCount, requestedAt: null, retryAt: null, lastError: null };
    await prisma.findingGeneration.upsert({ where: { storeId }, create: { storeId, ...data }, update: data });
  }

  async requestRecompute(storeId: string, at: Date): Promise<void> {
    await prisma.findingGeneration.upsert({ where: { storeId }, create: { storeId, requestedAt: at }, update: { requestedAt: at } });
  }

  async claimDue(limit: number, now: Date, staleBefore: Date): Promise<Array<{ storeId: string; claimToken: string }>> {
    const claimToken = randomUUID();
    return prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; storeId: string }>>(Prisma.sql`
        SELECT "id", "storeId" FROM "FindingGeneration"
        WHERE ("claimedAt" IS NULL OR "claimedAt" <= ${staleBefore})
          AND ("retryAt" IS NULL OR "retryAt" <= ${now})
          AND (("requestedAt" IS NOT NULL AND "requestedAt" <= ${now}) OR ("nextDailyAt" IS NOT NULL AND "nextDailyAt" <= ${now}))
        ORDER BY COALESCE("requestedAt", "nextDailyAt") ASC
        FOR UPDATE SKIP LOCKED
        LIMIT ${limit}
      `);
      if (rows.length === 0) return [];
      await tx.findingGeneration.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: 'RUNNING', claimedAt: now, claimToken, lastStartedAt: now } });
      return rows.map((r) => ({ storeId: r.storeId, claimToken }));
    });
  }

  async storeTimezone(storeId: string): Promise<string | null> {
    return (await prisma.store.findUnique({ where: { id: storeId }, select: { ianaTimezone: true } }))?.ianaTimezone ?? null;
  }

  async completeSuccess(input: { storeId: string; claimToken: string; now: Date; requestedBefore: Date; nextDailyAt: Date; findingCount: number; unregisteredRules: string[] }) {
    // A recompute requested while this run was working is kept: only requests older than the run start are consumed.
    await prisma.findingGeneration.updateMany({ where: { storeId: input.storeId, claimToken: input.claimToken, requestedAt: { lte: input.requestedBefore } }, data: { requestedAt: null } });
    await prisma.findingGeneration.updateMany({
      where: { storeId: input.storeId, claimToken: input.claimToken },
      data: { status: 'IDLE', claimedAt: null, claimToken: null, failureCount: 0, retryAt: null, lastError: null, lastSucceededAt: input.now, nextDailyAt: input.nextDailyAt, lastFindingCount: input.findingCount, lastUnregisteredRules: asInput(input.unregisteredRules) },
    });
  }

  async completeFailure(input: { storeId: string; claimToken: string; retryAt: Date; error: string }) {
    await prisma.findingGeneration.updateMany({
      where: { storeId: input.storeId, claimToken: input.claimToken },
      data: { status: 'IDLE', claimedAt: null, claimToken: null, failureCount: { increment: 1 }, retryAt: input.retryAt, lastError: input.error.slice(0, 300) },
    });
  }

  async failureCount(storeId: string): Promise<number> {
    return (await prisma.findingGeneration.findUnique({ where: { storeId }, select: { failureCount: true } }))?.failureCount ?? 0;
  }

  /** Durable wake-up for the worker. It only ever moves a pending deadline earlier. */
  async scheduleWork(dueAt: Date): Promise<void> {
    await prisma.$executeRaw`SELECT metrico_schedule_work('findings', ${dueAt}::timestamptz)`;
  }

  /** The earliest moment any store needs work, for the worker wake-up. */
  async nextWake(): Promise<Date | null> {
    const rows = await prisma.$queryRaw<Array<{ at: Date | null }>>(Prisma.sql`
      SELECT MIN(GREATEST(COALESCE("retryAt", '-infinity'::timestamp), LEAST(COALESCE("requestedAt", 'infinity'::timestamp), COALESCE("nextDailyAt", 'infinity'::timestamp))))
        FILTER (WHERE "requestedAt" IS NOT NULL OR "nextDailyAt" IS NOT NULL) AS at
      FROM "FindingGeneration" WHERE "claimedAt" IS NULL
    `);
    const at = rows[0]?.at ?? null;
    return at && Number.isFinite(at.getTime()) ? at : null;
  }
}
