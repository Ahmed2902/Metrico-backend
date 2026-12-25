import type { CostCategory, Prisma } from '../../generated/prisma/client.js';
import { Prisma as PrismaNamespace } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import type { PlanVersion, StoredPayment } from './expense-schedule.js';
import type { ExpenseRecord } from './expense-views.js';

export const MAX_ACTIVE_EXPENSES = 500;
export const MAX_GROUPS = 50;
export const MAX_DEPARTMENTS = 100;

type Tx = Prisma.TransactionClient;
const num = (value: { toString(): string } | null) => (value === null ? null : Number(value.toString()));

const INCLUDE = { versions: { orderBy: { fromPeriodStart: 'asc' } }, payments: { orderBy: { periodStart: 'asc' } } } as const satisfies Prisma.ExpenseInclude;
type Row = Prisma.ExpenseGetPayload<{ include: typeof INCLUDE }>;

/** An expense as stored, with its versions and the payments that have something stored. */
export interface ExpenseRow extends ExpenseRecord {
  paidTo: string | null;
  notes: string | null;
  clientRequestId: string | null;
  replacesFixedCostKey: string | null;
  replacesFromMonth: string | null;
  voidedAt: Date | null;
  createdAt: Date;
  versionDates: Array<{ version: number; createdAt: Date }>;
}
const toExpense = (row: Row): ExpenseRow => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  repeat: row.repeat,
  coversMonth: row.coversMonth,
  startDate: row.startDate,
  endDate: row.endDate,
  trackPaymentsFrom: row.trackPaymentsFrom,
  versions: row.versions.map((v) => ({ version: v.version, fromDate: v.fromDate, fromPeriodStart: v.fromPeriodStart, amount: num(v.amount)!, currencyCode: v.currencyCode, payDay: v.payDay, groupId: v.groupId, departmentId: v.departmentId })),
  payments: row.payments.map((p) => ({ periodStart: p.periodStart, plannedAmount: num(p.plannedAmount), skipped: p.skipped, paidDate: p.paidDate, paidAmount: num(p.paidAmount) })),
  paidTo: row.paidTo,
  notes: row.notes,
  clientRequestId: row.clientRequestId,
  replacesFixedCostKey: row.replacesFixedCostKey,
  replacesFromMonth: row.replacesFromMonth,
  voidedAt: row.voidedAt,
  createdAt: row.createdAt,
  versionDates: row.versions.map((v) => ({ version: v.version, createdAt: v.createdAt })),
});

export interface GroupRow {
  id: string;
  name: string;
  nameKey: string;
  category: CostCategory;
  starterKey: string | null;
  archivedAt: Date | null;
}
export type DepartmentRow = Pick<GroupRow, 'id' | 'name' | 'nameKey' | 'archivedAt'>;
const GROUP = { id: true, name: true, nameKey: true, category: true, starterKey: true, archivedAt: true } as const;
const DEPARTMENT = { id: true, name: true, nameKey: true, archivedAt: true } as const;

export interface NewExpense {
  clientRequestId: string | null;
  kind: ExpenseRow['kind'];
  repeat: ExpenseRow['repeat'];
  coversMonth: ExpenseRow['coversMonth'];
  name: string;
  paidTo: string | null;
  notes: string | null;
  startDate: string;
  endDate: string | null;
  trackPaymentsFrom: string | null;
  replacesFixedCostKey: string | null;
  replacesFromMonth: string | null;
  createdByUserId: string | null;
  versions: PlanVersion[];
}
export interface ExpenseChange {
  header?: Partial<Pick<NewExpense, 'name' | 'paidTo' | 'notes' | 'endDate' | 'trackPaymentsFrom'>> & { voidedAt?: Date; voidedByUserId?: string | null };
  /** The full list. A version that is known by its period is updated in place. */
  versions?: PlanVersion[];
  /** What is stored about one payment from now on. */
  payment?: StoredPayment;
}
export type CreateResult = { status: 'CREATED' | 'EXISTING'; row: ExpenseRow } | { status: 'TOO_MANY' } | { status: 'ALREADY_REPLACED' };

const active = (today: string): Prisma.ExpenseWhereInput => ({ voidedAt: null, OR: [{ endDate: null }, { endDate: { gte: today } }] });

export class ExpenseRepository {
  storeInfo(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
  }

  // --- reads --------------------------------------------------------------------------------------------------------

  /** Expenses that started by a day and had not ended before another one. Removed ones are not in it. */
  async between(storeId: string, startedBy: string, notEndedBefore: string, expenseId?: string): Promise<ExpenseRow[]> {
    const rows = await prisma.expense.findMany({
      where: { storeId, voidedAt: null, startDate: { lte: startedBy }, OR: [{ endDate: null }, { endDate: { gte: notEndedBefore } }], ...(expenseId ? { id: expenseId } : {}) },
      include: INCLUDE,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toExpense);
  }

  /** Expenses that can still have a payment to make, or one made on or after a day. */
  async forCash(storeId: string, since: string): Promise<ExpenseRow[]> {
    const rows = await prisma.expense.findMany({
      where: { storeId, voidedAt: null, OR: [{ endDate: null }, { endDate: { gte: since } }, { trackPaymentsFrom: { not: null } }, { payments: { some: { paidDate: { gte: since } } } }] },
      include: INCLUDE,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toExpense);
  }

  /** Expenses whose payments are marked by hand: only these can have a late payment. */
  async tracked(storeId: string, expenseId?: string): Promise<ExpenseRow[]> {
    const rows = await prisma.expense.findMany({ where: { storeId, voidedAt: null, trackPaymentsFrom: { not: null }, ...(expenseId ? { id: expenseId } : {}) }, include: INCLUDE, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    return rows.map(toExpense);
  }

  /** The old monthly costs that became an expense, with the first month they no longer count. */
  async movedCosts(storeId: string): Promise<Map<string, string>> {
    const rows = await prisma.expense.findMany({ where: { storeId, voidedAt: null, replacesFixedCostKey: { not: null } }, select: { replacesFixedCostKey: true, replacesFromMonth: true } });
    return new Map(rows.map((r) => [r.replacesFixedCostKey!, r.replacesFromMonth!]));
  }

  async find(storeId: string, id: string): Promise<ExpenseRow | null> {
    const row = await prisma.expense.findFirst({ where: { id, storeId }, include: INCLUDE });
    return row ? toExpense(row) : null;
  }

  /** Newest first. `matches` decides on the versions, which the database cannot tell the one in effect of. */
  async list(storeId: string, today: string, filter: { state?: 'ACTIVE' | 'ENDED' | 'REMOVED' | undefined; kind?: ExpenseRow['kind'] | undefined; matches?: ((versions: Array<{ fromDate: string; groupId: string | null; departmentId: string | null }>) => boolean) | undefined }, page: { skip: number; take: number }) {
    const state: Prisma.ExpenseWhereInput = filter.state === 'REMOVED' ? { voidedAt: { not: null } } : filter.state === 'ACTIVE' ? active(today) : filter.state === 'ENDED' ? { voidedAt: null, endDate: { lt: today } } : { voidedAt: null };
    const where: Prisma.ExpenseWhereInput = { storeId, ...state, ...(filter.kind ? { kind: filter.kind } : {}) };
    const orderBy: Prisma.ExpenseOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'asc' }];
    if (filter.matches) {
      const light = await prisma.expense.findMany({ where, orderBy, select: { id: true, versions: { select: { fromDate: true, groupId: true, departmentId: true }, orderBy: { fromPeriodStart: 'asc' } } } });
      const ids = light.filter((r) => filter.matches!(r.versions)).map((r) => r.id);
      const rows = await prisma.expense.findMany({ where: { storeId, id: { in: ids.slice(page.skip, page.skip + page.take) } }, include: INCLUDE, orderBy });
      return { total: ids.length, rows: rows.map(toExpense) };
    }
    const [total, rows] = await Promise.all([prisma.expense.count({ where }), prisma.expense.findMany({ where, include: INCLUDE, orderBy, ...page })]);
    return { total, rows: rows.map(toExpense) };
  }

  /** The names in use, to tell that a cost is entered twice. */
  async activeNames(storeId: string, today: string): Promise<Array<{ id: string; name: string }>> {
    return prisma.expense.findMany({ where: { storeId, ...active(today) }, select: { id: true, name: true } });
  }

  /** What the store already counts in another way. */
  async countedElsewhere(storeId: string) {
    const [ads, courier, shipping, fees, purchases] = await Promise.all([
      prisma.adConnection.count({ where: { storeId, status: { in: ['ACTIVE', 'REAUTH_REQUIRED'] } } }),
      prisma.courierConnection.count({ where: { storeId, status: { in: ['ACTIVE', 'REAUTH_REQUIRED'] } } }),
      prisma.shippingCostSetting.count({ where: { storeId } }),
      prisma.paymentFeeRule.count({ where: { storeId, effectiveUntil: null } }),
      prisma.stockPurchase.count({ where: { storeId, status: { not: 'CANCELLED' } } }),
    ]);
    return { ads: ads > 0, courier: courier + shipping > 0, paymentFees: fees > 0, stock: purchases > 0 };
  }

  // --- groups and departments ---------------------------------------------------------------------------------------

  groups(storeId: string): Promise<GroupRow[]> {
    return prisma.expenseGroup.findMany({ where: { storeId }, select: GROUP, orderBy: { createdAt: 'asc' } });
  }

  departments(storeId: string): Promise<DepartmentRow[]> {
    return prisma.expenseDepartment.findMany({ where: { storeId }, select: DEPARTMENT, orderBy: { createdAt: 'asc' } });
  }

  /** Groups and departments that an expense uses or used. */
  async inUse(storeId: string): Promise<{ groups: Set<string>; departments: Set<string> }> {
    const where = { storeId, expense: { voidedAt: null } };
    const [groups, departments] = await Promise.all([
      prisma.expenseVersion.findMany({ where: { ...where, groupId: { not: null } }, distinct: ['groupId'], select: { groupId: true } }),
      prisma.expenseVersion.findMany({ where: { ...where, departmentId: { not: null } }, distinct: ['departmentId'], select: { departmentId: true } }),
    ]);
    return { groups: new Set(groups.map((g) => g.groupId!)), departments: new Set(departments.map((d) => d.departmentId!)) };
  }

  /** Writes a group or department. Writes of one store run one after the other, so `decide` sees every name in use. */
  async saveGroup(storeId: string, decide: (rows: GroupRow[]) => GroupRow): Promise<GroupRow> {
    return prisma.$transaction(async (tx) => {
      await this.lockStore(tx, storeId);
      const { id, ...data } = decide(await tx.expenseGroup.findMany({ where: { storeId }, select: GROUP }));
      if ((await tx.expenseGroup.updateMany({ where: { id, storeId }, data: { name: data.name, nameKey: data.nameKey, archivedAt: data.archivedAt, updatedAt: new Date() } })).count === 0) await tx.expenseGroup.create({ data: { id, storeId, ...data } });
      return { id, ...data };
    });
  }

  async saveDepartment(storeId: string, decide: (rows: DepartmentRow[]) => DepartmentRow): Promise<DepartmentRow> {
    return prisma.$transaction(async (tx) => {
      await this.lockStore(tx, storeId);
      const { id, ...data } = decide(await tx.expenseDepartment.findMany({ where: { storeId }, select: DEPARTMENT }));
      if ((await tx.expenseDepartment.updateMany({ where: { id, storeId }, data: { ...data, updatedAt: new Date() } })).count === 0) await tx.expenseDepartment.create({ data: { id, storeId, ...data } });
      return { id, ...data };
    });
  }

  // --- writes -------------------------------------------------------------------------------------------------------

  /** NO KEY UPDATE: other tables can still insert rows that point at this store. */
  private lockStore(tx: Tx, storeId: string) {
    return tx.$queryRaw`SELECT "id" FROM "Store" WHERE "id" = ${storeId}::uuid FOR NO KEY UPDATE`;
  }

  /** A starter group has no row until it is used. */
  private async writeStarter(tx: Tx, storeId: string, starter: GroupRow | null) {
    if (starter) await tx.expenseGroup.createMany({ data: [{ storeId, ...starter }], skipDuplicates: true });
  }

  /**
   * Creates of one store run one after the other, so the count holds and a repeated request finds the first expense before it is
   * counted. The unique (store, clientRequestId) index is the guarantee, as for stock purchases.
   */
  async create(storeId: string, input: NewExpense, today: string, starter: GroupRow | null = null): Promise<CreateResult> {
    const { versions, ...header } = input;
    try {
      const result = await prisma.$transaction(async (tx) => {
        await this.lockStore(tx, storeId);
        if (input.clientRequestId !== null) {
          const existing = await tx.expense.findFirst({ where: { storeId, clientRequestId: input.clientRequestId }, select: { id: true } });
          if (existing) return { status: 'EXISTING' as const, id: existing.id };
        }
        if (input.replacesFixedCostKey !== null && (await tx.expense.count({ where: { storeId, voidedAt: null, replacesFixedCostKey: input.replacesFixedCostKey } })) > 0) return { status: 'ALREADY_REPLACED' as const };
        if ((await tx.expense.count({ where: { storeId, ...active(today) } })) >= MAX_ACTIVE_EXPENSES) return { status: 'TOO_MANY' as const };
        await this.writeStarter(tx, storeId, starter);
        const expense = await tx.expense.create({ data: { storeId, ...header }, select: { id: true } });
        await tx.expenseVersion.createMany({ data: versions.map((v) => ({ storeId, expenseId: expense.id, createdByUserId: input.createdByUserId, ...v })) });
        return { status: 'CREATED' as const, id: expense.id };
      });
      if (result.status === 'TOO_MANY' || result.status === 'ALREADY_REPLACED') return { status: result.status };
      return { status: result.status, row: (await this.find(storeId, result.id))! };
    } catch (error) {
      if (input.clientRequestId !== null && error instanceof PrismaNamespace.PrismaClientKnownRequestError && error.code === 'P2002') {
        const row = await prisma.expense.findFirst({ where: { storeId, clientRequestId: input.clientRequestId }, include: INCLUDE });
        if (row) return { status: 'EXISTING', row: toExpense(row) };
      }
      throw error;
    }
  }

  /**
   * Reads the expense under a row lock, lets `decide` work out the change from what is really stored, and writes it. Two changes
   * therefore run one after the other. Null when the expense is not this store's.
   */
  async change(storeId: string, id: string, userId: string | null, decide: (current: ExpenseRow) => ExpenseChange, starter: GroupRow | null = null): Promise<ExpenseRow | null> {
    const found = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Expense" WHERE "id" = ${id}::uuid AND "storeId" = ${storeId}::uuid FOR UPDATE`;
      if (locked.length === 0) return false;
      const current = toExpense(await tx.expense.findFirstOrThrow({ where: { id, storeId }, include: INCLUDE }));
      const next = decide(current);
      if (next.versions) {
        await this.writeStarter(tx, storeId, starter);
        const known = new Set(current.versions.map((v) => v.fromPeriodStart));
        for (const { fromPeriodStart, ...data } of next.versions) {
          if (known.has(fromPeriodStart)) await tx.expenseVersion.updateMany({ where: { storeId, expenseId: id, fromPeriodStart }, data });
          else await tx.expenseVersion.create({ data: { storeId, expenseId: id, fromPeriodStart, createdByUserId: userId, ...data } });
        }
      }
      if (next.payment) await this.writePayment(tx, storeId, id, userId, next.payment);
      await tx.expense.updateMany({ where: { id, storeId }, data: { ...next.header, updatedAt: new Date() } });
      return true;
    });
    return found ? this.find(storeId, id) : null;
  }

  /** A payment with nothing left to store has no row. */
  private async writePayment(tx: Tx, storeId: string, expenseId: string, userId: string | null, { periodStart, ...data }: StoredPayment) {
    await tx.expensePayment.deleteMany({ where: { storeId, expenseId, periodStart } });
    if (data.plannedAmount !== null || data.skipped || data.paidDate !== null) await tx.expensePayment.create({ data: { storeId, expenseId, periodStart, updatedByUserId: userId, ...data } });
  }
}
