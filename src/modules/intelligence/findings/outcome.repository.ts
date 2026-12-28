import { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import type { OutcomeAction, OutcomeSnapshot, OutcomeTarget, OutcomeVerdict } from './outcome.js';

export interface OutcomeRecord {
  id: string;
  storeId: string;
  /** The stored row id of the finding (not its public `fnd_` key). */
  findingRowId: string;
  findingKey: string;
  action: OutcomeAction;
  target: OutcomeTarget;
  doneOn: string;
  windowDays: number;
  reviewOn: string;
  doneAt: Date;
  baseline: OutcomeSnapshot;
  result: OutcomeSnapshot | null;
  verdict: OutcomeVerdict;
  summary: string | null;
  note: string | null;
  measuredAt: Date | null;
}

export interface NewOutcome {
  storeId: string;
  findingRowId: string;
  action: OutcomeAction;
  target: OutcomeTarget;
  doneOn: string;
  windowDays: number;
  reviewOn: string;
  doneAt: Date;
  baseline: OutcomeSnapshot;
}

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const iso = (value: Date) => value.toISOString().slice(0, 10);
const asJson = (value: unknown) => value as Prisma.InputJsonValue;

type Row = Prisma.FindingOutcomeGetPayload<{ include: { finding: { select: { key: true } } } }>;

function toRecord(row: Row): OutcomeRecord {
  return {
    id: row.id,
    storeId: row.storeId,
    findingRowId: row.findingId,
    findingKey: row.finding.key,
    action: row.action as OutcomeAction,
    target: { type: row.targetType, id: row.targetId, name: row.targetName },
    doneOn: iso(row.doneOn),
    windowDays: row.windowDays,
    reviewOn: iso(row.reviewOn),
    doneAt: row.doneAt,
    baseline: row.baseline as unknown as OutcomeSnapshot,
    result: row.result as unknown as OutcomeSnapshot | null,
    verdict: row.verdict,
    summary: row.summary,
    note: row.note,
    measuredAt: row.measuredAt,
  };
}

const include = { finding: { select: { key: true } } } as const;

/** Stores what was measured when a decision was marked Done, and what was measured after the review date. */
export class FindingOutcomeRepository {
  storeTimezone(storeId: string): Promise<string | null> {
    return prisma.store.findUnique({ where: { id: storeId }, select: { ianaTimezone: true } }).then((s) => s?.ianaTimezone ?? null);
  }

  async pendingFor(findingRowId: string): Promise<OutcomeRecord | null> {
    const row = await prisma.findingOutcome.findFirst({ where: { findingId: findingRowId, verdict: 'PENDING' }, include });
    return row ? toRecord(row) : null;
  }

  /**
   * Adds the outcome unless this finding already has one waiting for its review, so marking Done twice does not duplicate.
   * The finding row is locked for the check, so two requests at once still make one row.
   */
  async createIfNonePending(input: NewOutcome): Promise<{ created: boolean; record: OutcomeRecord }> {
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Finding" WHERE "id" = ${input.findingRowId}::uuid FOR UPDATE`;
      const existing = await tx.findingOutcome.findFirst({ where: { findingId: input.findingRowId, verdict: 'PENDING' }, include });
      if (existing) return { created: false, record: toRecord(existing) };
      const row = await tx.findingOutcome.create({
        data: {
          storeId: input.storeId,
          findingId: input.findingRowId,
          action: input.action,
          targetType: input.target.type,
          targetId: input.target.id,
          targetName: input.target.name?.slice(0, 200) ?? null,
          doneOn: day(input.doneOn),
          windowDays: input.windowDays,
          reviewOn: day(input.reviewOn),
          doneAt: input.doneAt,
          baseline: asJson(input.baseline),
        },
        include,
      });
      return { created: true, record: toRecord(row) };
    });
  }

  /** Waiting outcomes whose review day has come (by UTC date; the service re-checks in the store's own timezone). */
  async due(todayUtc: string, limit: number): Promise<OutcomeRecord[]> {
    const rows = await prisma.findingOutcome.findMany({ where: { verdict: 'PENDING', reviewOn: { lte: day(todayUtc) } }, orderBy: { reviewOn: 'asc' }, take: limit, include });
    return rows.map(toRecord);
  }

  /** Other decisions on the same target marked Done inside a span, which can muddy the comparison. */
  async otherDoneOnTarget(record: OutcomeRecord, from: Date, to: Date): Promise<number> {
    if (record.target.id === null) return 0;
    return prisma.findingOutcome.count({ where: { storeId: record.storeId, targetType: record.target.type, targetId: record.target.id, id: { not: record.id }, doneAt: { gt: from, lte: to } } });
  }

  async complete(id: string, data: { verdict: Exclude<OutcomeVerdict, 'PENDING'>; summary: string; note: string | null; result: OutcomeSnapshot | null; measuredAt: Date }): Promise<void> {
    await prisma.findingOutcome.updateMany({
      where: { id, verdict: 'PENDING' },
      data: { verdict: data.verdict, summary: data.summary.slice(0, 500), note: data.note?.slice(0, 300) ?? null, result: data.result ? asJson(data.result) : Prisma.JsonNull, measuredAt: data.measuredAt },
    });
  }

  /** How many decisions marked Done ended how, over the life of the store. */
  async countByVerdict(storeId: string): Promise<Record<OutcomeVerdict, number>> {
    const rows = await prisma.findingOutcome.groupBy({ by: ['verdict'], where: { storeId }, _count: { _all: true } });
    const of = (verdict: OutcomeVerdict) => rows.find((r) => r.verdict === verdict)?._count._all ?? 0;
    return { PENDING: of('PENDING'), WORKED: of('WORKED'), DID_NOT_WORK: of('DID_NOT_WORK'), INCONCLUSIVE: of('INCONCLUSIVE') };
  }

  /** The newest outcome for each finding key. */
  async latestByKeys(storeId: string, keys: readonly string[]): Promise<Map<string, OutcomeRecord>> {
    if (keys.length === 0) return new Map();
    const rows = await prisma.findingOutcome.findMany({ where: { storeId, finding: { key: { in: [...keys] } } }, orderBy: { doneAt: 'desc' }, include });
    const out = new Map<string, OutcomeRecord>();
    for (const row of rows) if (!out.has(row.finding.key)) out.set(row.finding.key, toRecord(row));
    return out;
  }
}
