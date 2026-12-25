import type { CostCategory, Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';

const num = (value: { toString(): string }) => Number(value.toString());

type FixedRecord = Awaited<ReturnType<typeof prisma.fixedCost.findMany>>[number];
export const toFixed = (row: FixedRecord) => ({
  id: row.id,
  costKey: row.costKey,
  version: row.version,
  name: row.name,
  category: row.category,
  amount: num(row.amount),
  currencyCode: row.currencyCode,
  startMonth: row.startMonth,
  endMonth: row.endMonth,
  notes: row.notes,
  createdAt: row.createdAt,
  createdByUserId: row.createdByUserId,
});
export type FixedCostRow = ReturnType<typeof toFixed>;

type OneOffRecord = Awaited<ReturnType<typeof prisma.oneOffExpense.findMany>>[number];
export const toOneOff = (row: OneOffRecord) => ({
  id: row.id,
  name: row.name,
  category: row.category,
  amount: num(row.amount),
  currencyCode: row.currencyCode,
  expenseDate: row.expenseDate,
  notes: row.notes,
  createdAt: row.createdAt,
  createdByUserId: row.createdByUserId,
  voidedAt: row.voidedAt,
});
export type OneOffRow = ReturnType<typeof toOneOff>;

export class OperatingCostRepository {
  storeInfo(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
  }

  async fixedHistory(storeId: string, costKey: string) {
    return (await prisma.fixedCost.findMany({ where: { storeId, costKey }, orderBy: { version: 'asc' } })).map(toFixed);
  }

  /** The latest version of every fixed cost. */
  async fixedHeads(storeId: string) {
    const rows = await prisma.fixedCost.findMany({ where: { storeId }, orderBy: [{ costKey: 'asc' }, { version: 'desc' }], distinct: ['costKey'] });
    return rows.map(toFixed).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  /** Every version that charges any month between `fromMonth` and `toMonth`. */
  async fixedOverlapping(storeId: string, fromMonth: string, toMonth: string) {
    const rows = await prisma.fixedCost.findMany({
      where: { storeId, startMonth: { lte: toMonth }, OR: [{ endMonth: null }, { endMonth: { gte: fromMonth } }] },
      orderBy: [{ costKey: 'asc' }, { version: 'asc' }],
    });
    return rows.map(toFixed);
  }

  async createFixed(storeId: string, data: { name: string; category: CostCategory; amount: number; currencyCode: string; startMonth: string; endMonth: string | null; notes: string | null; createdByUserId: string | null }) {
    return toFixed(await prisma.fixedCost.create({ data: { ...data, storeId, costKey: crypto.randomUUID(), version: 1 } }));
  }

  /** Ends the current version the month before the change and adds the next, together. */
  async appendFixedVersion(storeId: string, head: FixedCostRow, closeEnd: string | null, data: Omit<Parameters<OperatingCostRepository['createFixed']>[1], never>, notMoved: boolean) {
    return this.withHead(storeId, head, notMoved, async (tx) => {
      if (closeEnd !== null) await tx.fixedCost.update({ where: { id: head.id }, data: { endMonth: closeEnd } });
      return toFixed(await tx.fixedCost.create({ data: { ...data, storeId, costKey: head.costKey, version: head.version + 1 } }));
    });
  }

  async endFixed(storeId: string, head: FixedCostRow, lastMonth: string, notMoved: boolean) {
    return this.withHead(storeId, head, notMoved, async (tx) => toFixed(await tx.fixedCost.update({ where: { id: head.id }, data: { endMonth: lastMonth } })));
  }

  /**
   * Writes under the lock that making an expense out of a cost takes too (expense.repository.ts). Null when the cost is no longer
   * as it was read, or, with `notMoved`, when it became an expense in between.
   */
  private withHead<T>(storeId: string, head: FixedCostRow, notMoved: boolean, write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T | null> {
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Store" WHERE "id" = ${storeId}::uuid FOR NO KEY UPDATE`;
      const now = await tx.fixedCost.findFirst({ where: { storeId, costKey: head.costKey }, orderBy: { version: 'desc' }, select: { id: true, endMonth: true } });
      if (now?.id !== head.id || now.endMonth !== head.endMonth) return null;
      if (notMoved && (await tx.expense.count({ where: { storeId, voidedAt: null, replacesFixedCostKey: head.costKey } })) > 0) return null;
      return write(tx);
    });
  }

  async createOneOff(storeId: string, data: { name: string; category: CostCategory; amount: number; currencyCode: string; expenseDate: string; notes: string | null; createdByUserId: string | null }) {
    return toOneOff(await prisma.oneOffExpense.create({ data: { ...data, storeId } }));
  }

  async oneOffs(storeId: string, from: string, to: string, includeVoided = false) {
    const rows = await prisma.oneOffExpense.findMany({
      where: { storeId, expenseDate: { gte: from, lte: to }, ...(includeVoided ? {} : { voidedAt: null }) },
      orderBy: [{ expenseDate: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map(toOneOff);
  }

  findOneOff(storeId: string, id: string) {
    return prisma.oneOffExpense.findFirst({ where: { id, storeId } }).then((row) => (row ? toOneOff(row) : null));
  }

  async voidOneOff(id: string, userId: string | null, at: Date) {
    return toOneOff(await prisma.oneOffExpense.update({ where: { id }, data: { voidedAt: at, voidedByUserId: userId } }));
  }
}
