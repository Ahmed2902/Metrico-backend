import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import type { ScheduleTiming } from './schedule-time.js';

const recipientSelect = { id: true, userId: true, email: true, unsubscribedAt: true } as const;
const scheduleSelect = {
  id: true, storeId: true, reportType: true, frequency: true, weekday: true, dayOfMonth: true, sendHour: true, sendMinute: true, format: true, enabled: true,
  nextSendAt: true, lastRunAt: true, lastResult: true, lastError: true, lastReportId: true, createdByUserId: true, createdAt: true,
  recipients: { select: recipientSelect, orderBy: { createdAt: 'asc' as const } },
  store: { select: { ianaTimezone: true, name: true } },
} satisfies Prisma.ReportScheduleSelect;

export type ScheduleRow = Prisma.ReportScheduleGetPayload<{ select: typeof scheduleSelect }>;
export interface RecipientInput {
  userId?: string;
  email?: string;
}
export interface ScheduleData {
  reportType: string;
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  weekday: number | null;
  dayOfMonth: number | null;
  sendHour: number;
  sendMinute: number;
  format: 'EMAIL_PDF' | 'EMAIL_LINK';
  enabled: boolean;
  nextSendAt: Date;
}

export interface ClaimedDelivery {
  id: string;
  scheduleId: string;
  dueAt: Date;
  attempts: number;
  delivered: string[];
  reportId: string | null;
  schedule: ScheduleRow;
}

export class ReportScheduleRepository {
  storeInfo(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { id: true, ianaTimezone: true, name: true } });
  }
  members(storeId: string, userIds?: string[]) {
    return prisma.storeMembership.findMany({
      where: { storeId, disabledAt: null, ...(userIds ? { userId: { in: userIds } } : {}) },
      select: { userId: true, role: true, user: { select: { email: true, name: true } } },
    });
  }
  count(storeId: string) {
    return prisma.reportSchedule.count({ where: { storeId } });
  }
  list(storeId: string) {
    return prisma.reportSchedule.findMany({ where: { storeId }, orderBy: { createdAt: 'asc' }, select: scheduleSelect });
  }
  find(storeId: string, id: string) {
    return prisma.reportSchedule.findFirst({ where: { id, storeId }, select: scheduleSelect });
  }

  async create(storeId: string, userId: string | null, data: ScheduleData, recipients: RecipientInput[]) {
    const row = await prisma.reportSchedule.create({
      data: { storeId, createdByUserId: userId, ...data, recipients: { create: recipients } },
      select: scheduleSelect,
    });
    await this.signal(row.nextSendAt);
    return row;
  }

  /** Recipients are replaced as a set; an outside address that stays keeps its unsubscribed state. */
  async update(id: string, data: Partial<ScheduleData>, recipients?: RecipientInput[]) {
    const row = await prisma.$transaction(async (tx) => {
      if (recipients) {
        const existing = await tx.reportScheduleRecipient.findMany({ where: { scheduleId: id }, select: recipientSelect });
        const keep = (r: RecipientInput) => existing.find((e) => (r.userId ? e.userId === r.userId : e.email === r.email));
        const wanted = new Set(recipients.map((r) => keep(r)?.id).filter(Boolean) as string[]);
        await tx.reportScheduleRecipient.deleteMany({ where: { scheduleId: id, id: { notIn: [...wanted] } } });
        await tx.reportScheduleRecipient.createMany({ data: recipients.filter((r) => !keep(r)).map((r) => ({ scheduleId: id, ...r })) });
      }
      return tx.reportSchedule.update({ where: { id }, data, select: scheduleSelect });
    });
    if (row.enabled) await this.signal(row.nextSendAt);
    return row;
  }

  async remove(id: string) {
    await prisma.reportSchedule.delete({ where: { id } });
  }

  deliveries(scheduleId: string, limit: number) {
    return prisma.reportDelivery.findMany({
      where: { scheduleId }, orderBy: { dueAt: 'desc' }, take: limit,
      select: { id: true, dueAt: true, status: true, attempts: true, result: true, lastError: true, reportId: true, periodFrom: true, periodTo: true, finishedAt: true },
    });
  }

  /** Wakes the worker at `at` (it also wakes for retries through the same signal). */
  async signal(at: Date) {
    await prisma.$executeRaw`SELECT metrico_schedule_work('reportSchedules', ${at}::timestamptz)`;
  }

  /**
   * Turns every due schedule into exactly one delivery and moves its next send forward, in one transaction per schedule.
   * Rows are locked with SKIP LOCKED, so two workers never take the same schedule, and the unique (schedule, dueAt) is a second guard.
   */
  async enqueueDue(now: Date, limit: number, next: (schedule: ScheduleRow, from: Date) => Date): Promise<number> {
    let created = 0;
    for (let i = 0; i < limit; i++) {
      const done = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "ReportSchedule" WHERE enabled AND "nextSendAt" <= ${now} ORDER BY "nextSendAt" LIMIT 1 FOR UPDATE SKIP LOCKED`;
        if (locked.length === 0) return false;
        const schedule = await tx.reportSchedule.findUniqueOrThrow({ where: { id: locked[0]!.id }, select: scheduleSelect });
        await tx.reportDelivery.upsert({
          where: { scheduleId_dueAt: { scheduleId: schedule.id, dueAt: schedule.nextSendAt } },
          create: { scheduleId: schedule.id, dueAt: schedule.nextSendAt, nextAttemptAt: now },
          update: {},
        });
        await tx.reportSchedule.update({ where: { id: schedule.id }, data: { nextSendAt: next(schedule, now) } });
        return true;
      });
      if (!done) break;
      created++;
    }
    return created;
  }

  /** Claims one delivery that is due (or whose worker died more than 10 minutes ago) and counts the attempt. */
  async claimDelivery(now: Date): Promise<ClaimedDelivery | null> {
    const stale = new Date(now.getTime() - 10 * 60_000);
    return prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "ReportDelivery"
        WHERE (status = 'PENDING' AND "nextAttemptAt" <= ${now}) OR (status = 'PROCESSING' AND "processingStartedAt" < ${stale})
        ORDER BY "nextAttemptAt" LIMIT 1 FOR UPDATE SKIP LOCKED`;
      if (locked.length === 0) return null;
      const row = await tx.reportDelivery.update({
        where: { id: locked[0]!.id },
        data: { status: 'PROCESSING', processingStartedAt: now, attempts: { increment: 1 } },
        select: { id: true, scheduleId: true, dueAt: true, attempts: true, delivered: true, reportId: true, schedule: { select: scheduleSelect } },
      });
      return { ...row, delivered: Array.isArray(row.delivered) ? (row.delivered as string[]) : [] };
    });
  }

  async retryLater(id: string, data: { nextAttemptAt: Date; lastError: string; delivered: string[]; reportId: string | null; periodFrom: string; periodTo: string }) {
    await prisma.reportDelivery.update({
      where: { id },
      data: { status: 'PENDING', processingStartedAt: null, nextAttemptAt: data.nextAttemptAt, lastError: data.lastError.slice(0, 1000), delivered: data.delivered, reportId: data.reportId, periodFrom: new Date(data.periodFrom), periodTo: new Date(data.periodTo) },
    });
    await this.signal(data.nextAttemptAt);
  }

  /** Ends a delivery and records its result on the schedule, where the merchant sees it. */
  async finish(id: string, scheduleId: string, now: Date, data: { result: 'SENT' | 'SENT_PARTIAL' | 'FAILED' | 'SKIPPED_BLOCKED'; lastError: string | null; delivered: string[]; reportId: string | null; periodFrom: string; periodTo: string; linkId: string | null }) {
    await prisma.$transaction([
      prisma.reportDelivery.update({
        where: { id },
        data: { status: 'DONE', processingStartedAt: null, finishedAt: now, result: data.result, lastError: data.lastError?.slice(0, 1000) ?? null, delivered: data.delivered, reportId: data.reportId, periodFrom: new Date(data.periodFrom), periodTo: new Date(data.periodTo), linkId: data.linkId },
      }),
      prisma.reportSchedule.update({ where: { id: scheduleId }, data: { lastRunAt: now, lastResult: data.result, lastError: data.lastError?.slice(0, 1000) ?? null, lastReportId: data.reportId } }),
    ]);
  }

  /** "Send now": a delivery due immediately, kept in the history like any other. */
  async enqueueNow(scheduleId: string, now: Date) {
    await prisma.reportDelivery.upsert({ where: { scheduleId_dueAt: { scheduleId, dueAt: now } }, create: { scheduleId, dueAt: now, nextAttemptAt: now }, update: {} });
    await this.signal(now);
  }

  recipient(id: string) {
    return prisma.reportScheduleRecipient.findUnique({ where: { id }, select: { id: true, email: true, unsubscribedAt: true } });
  }
  async unsubscribe(id: string, now: Date) {
    await prisma.reportScheduleRecipient.updateMany({ where: { id, email: { not: null }, unsubscribedAt: null }, data: { unsubscribedAt: now } });
  }
}

export type { ScheduleTiming };
