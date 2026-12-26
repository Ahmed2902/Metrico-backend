import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import type { ClosedFigures } from './month-closing.js';

export interface ClosedMonth {
  month: string;
  version: number;
  currencyCode: string;
  closedAt: Date;
  acceptedMissing: boolean;
  figures: ClosedFigures;
}

/** The closed months of a store. Figures are written once; opening a month again only ends the row. */
export class MonthClosingRepository {
  /** The closings in force among these months. */
  async inForce(storeId: string, months: string[]): Promise<Map<string, ClosedMonth>> {
    const rows = await prisma.monthClosing.findMany({
      where: { storeId, month: { in: months }, reopenedAt: null },
      select: { month: true, version: true, currencyCode: true, closedAt: true, acceptedMissing: true, figures: true },
    });
    return new Map(rows.map((row) => [row.month, { ...row, figures: row.figures as unknown as ClosedFigures }]));
  }

  /** Every closing of one month, the newest first, with the names of who closed and opened it. */
  async history(storeId: string, month: string) {
    const rows = await prisma.monthClosing.findMany({ where: { storeId, month }, orderBy: { version: 'desc' } });
    const ids = [...new Set(rows.flatMap((row) => [row.closedByUserId, row.reopenedByUserId]).filter((id): id is string => id !== null))];
    const users = ids.length === 0 ? [] : await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    const name = (id: string | null) => users.find((user) => user.id === id)?.name ?? null;
    return rows.map((row) => ({ ...row, figures: row.figures as unknown as ClosedFigures, closedBy: name(row.closedByUserId), reopenedBy: name(row.reopenedByUserId) }));
  }

  /** The last day Shopify was read successfully. Null: never. */
  async shopifyReadAt(storeId: string): Promise<Date | null> {
    return (await prisma.shopifyConnection.findUnique({ where: { storeId }, select: { lastSyncedAt: true } }))?.lastSyncedAt ?? null;
  }

  /** False: the month is closed already. One at a time per month, so two people cannot both close it. */
  close(input: { closedAt: Date; storeId: string; month: string; currencyCode: string; figures: ClosedFigures; acceptedMissing: boolean; userId: string | null }): Promise<boolean> {
    const { storeId, month, userId, figures, ...rest } = input;
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`month-closing:${storeId}:${month}`}, 0::bigint))`;
      const last = await tx.monthClosing.findFirst({ where: { storeId, month }, orderBy: { version: 'desc' }, select: { version: true, reopenedAt: true } });
      if (last && last.reopenedAt === null) return false;
      await tx.monthClosing.create({ data: { storeId, month, version: (last?.version ?? 0) + 1, ...rest, figures: JSON.parse(JSON.stringify(figures)) as Prisma.InputJsonValue, closedByUserId: userId } });
      return true;
    });
  }

  /** False: the month is not closed. */
  async reopen(storeId: string, month: string, userId: string | null, reason: string, now: Date): Promise<boolean> {
    const { count } = await prisma.monthClosing.updateMany({ where: { storeId, month, reopenedAt: null }, data: { reopenedAt: now, reopenedByUserId: userId, reopenReason: reason } });
    return count > 0;
  }
}
