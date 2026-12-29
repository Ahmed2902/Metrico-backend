import type { CostCategory, Prisma } from '../../generated/prisma/client.js';
import { Prisma as PrismaNamespace } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { isPackaging } from './expense-hints.js';
import type { PlanVersion, StoredPayment } from './expense-schedule.js';
import type { ExpenseRecord } from './expense-views.js';
import type { SalaryPart } from './salary.js';

export const MAX_ACTIVE_EXPENSES = 500;
/** Ended ones and single payments included, removed ones not. */
export const MAX_EXPENSES = 5000;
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
  vatPercent: number | null;
  vatOnTop: boolean;
  clientRequestId: string | null;
  salaryId: string | null;
  salaryPart: SalaryPart | null;
  /** On the pay: the parts the merchant said there are none of. */
  salaryNone: SalaryPart[];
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
  versions: row.versions.map((v) => ({ version: v.version, fromDate: v.fromDate, fromPeriodStart: v.fromPeriodStart, amount: num(v.amount)!, currencyCode: v.currencyCode, payDay: v.payDay, firstDate: v.firstDate, groupId: v.groupId, departmentId: v.departmentId })),
  payments: row.payments.map((p) => ({ periodStart: p.periodStart, plannedAmount: num(p.plannedAmount), skipped: p.skipped, paidDate: p.paidDate, paidAmount: num(p.paidAmount) })),
  paidTo: row.paidTo,
  notes: row.notes,
  vatPercent: num(row.vatPercent),
  vatOnTop: row.vatOnTop,
  clientRequestId: row.clientRequestId,
  salaryId: row.salaryId,
  salaryPart: row.salaryPart,
  salaryNone: row.salaryNone,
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
  salaryId?: string;
  salaryPart?: SalaryPart;
  salaryNone?: SalaryPart[];
  kind: ExpenseRow['kind'];
  repeat: ExpenseRow['repeat'];
  coversMonth: ExpenseRow['coversMonth'];
  name: string;
  paidTo: string | null;
  notes: string | null;
  vatPercent: number | null;
  vatOnTop: boolean;
  startDate: string;
  endDate: string | null;
  trackPaymentsFrom: string | null;
  replacesFixedCostKey: string | null;
  replacesFromMonth: string | null;
  createdByUserId: string | null;
  versions: PlanVersion[];
}
/** The old cost as it was read. Another change of it in between must not be lost. */
export interface OldCostRead {
  costKey: string;
  history: ReadonlyArray<{ id: string; endMonth: string | null }>;
}
export interface ExpenseChange {
  header?: Partial<Pick<NewExpense, 'name' | 'paidTo' | 'notes' | 'vatPercent' | 'vatOnTop' | 'endDate' | 'trackPaymentsFrom' | 'salaryNone'>> & { voidedAt?: Date; voidedByUserId?: string | null };
  /** The full list. It takes the place of what is stored; a version is known by its number. */
  versions?: PlanVersion[];
  /** What is stored about one payment from now on. */
  payment?: StoredPayment;
}
export type CreateResult = { status: 'CREATED' | 'EXISTING'; row: ExpenseRow } | { status: 'TOO_MANY' } | { status: 'TOO_MANY_IN_ALL' } | { status: 'ALREADY_REPLACED' } | { status: 'OLD_COST_CHANGED' };

const active = (today: string): Prisma.ExpenseWhereInput => ({ voidedAt: null, OR: [{ endDate: null }, { endDate: { gte: today } }] });

export class ExpenseRepository {
  storeInfo(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true, getsVatBack: true } });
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
    const [ads, courier, shipping, fees, purchases, items] = await Promise.all([
      prisma.adConnection.count({ where: { storeId, status: { in: ['ACTIVE', 'REAUTH_REQUIRED'] } } }),
      prisma.courierConnection.count({ where: { storeId, status: { in: ['ACTIVE', 'REAUTH_REQUIRED'] } } }),
      prisma.shippingCostSetting.count({ where: { storeId } }),
      prisma.paymentFeeRule.count({ where: { storeId, effectiveUntil: null } }),
      prisma.stockPurchase.count({ where: { storeId, status: { not: 'CANCELLED' } } }),
      this.activeCostItems(storeId),
    ]);
    return { ads: ads > 0, courier: courier + shipping > 0, paymentFees: fees > 0, stock: purchases > 0, packaging: items.some(isPackaging) };
  }

  /** The names of the costs per piece or per order that are on. */
  async activeCostItems(storeId: string): Promise<string[]> {
    const now = new Date();
    const rows = await prisma.costItem.findMany({ where: { storeId, effectiveFrom: { lte: now }, OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: now } }] }, select: { name: true } });
    return rows.map((row) => row.name);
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
  async create(storeId: string, input: NewExpense, today: string, starter: GroupRow | null = null, oldCost: OldCostRead | null = null): Promise<CreateResult> {
    try {
      const result = await prisma.$transaction(async (tx) => {
        await this.lockStore(tx, storeId);
        if (input.clientRequestId !== null) {
          const existing = await tx.expense.findFirst({ where: { storeId, clientRequestId: input.clientRequestId }, select: { id: true } });
          if (existing) return { status: 'EXISTING' as const, id: existing.id };
        }
        if (input.replacesFixedCostKey !== null && (await tx.expense.count({ where: { storeId, voidedAt: null, replacesFixedCostKey: input.replacesFixedCostKey } })) > 0) return { status: 'ALREADY_REPLACED' as const };
        if ((await tx.expense.count({ where: { storeId, ...active(today) } })) >= MAX_ACTIVE_EXPENSES) return { status: 'TOO_MANY' as const };
        if ((await tx.expense.count({ where: { storeId, voidedAt: null } })) >= MAX_EXPENSES) return { status: 'TOO_MANY_IN_ALL' as const };
        if (oldCost) {
          const now = await tx.fixedCost.findMany({ where: { storeId, costKey: oldCost.costKey }, orderBy: { version: 'asc' }, select: { id: true, endMonth: true } });
          if (JSON.stringify(now) !== JSON.stringify(oldCost.history.map(({ id, endMonth }) => ({ id, endMonth })))) return { status: 'OLD_COST_CHANGED' as const };
        }
        await this.writeStarter(tx, storeId, starter);
        return { status: 'CREATED' as const, id: await this.insert(tx, storeId, input) };
      });
      if (result.status !== 'CREATED' && result.status !== 'EXISTING') return result;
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
      await this.apply(tx, storeId, id, userId, decide(current), starter);
      return true;
    });
    return found ? this.find(storeId, id) : null;
  }

  private async insert(tx: Tx, storeId: string, { versions, ...header }: NewExpense): Promise<string> {
    const expense = await tx.expense.create({ data: { storeId, ...header }, select: { id: true } });
    await tx.expenseVersion.createMany({ data: versions.map((v) => ({ storeId, expenseId: expense.id, createdByUserId: header.createdByUserId, ...v })) });
    return expense.id;
  }

  /** Every part of the salaries of a store, or of one salary, the oldest first. Removed ones are not in it. */
  async salaries(storeId: string, salaryId?: string): Promise<ExpenseRow[]> {
    const rows = await prisma.expense.findMany({ where: { storeId, voidedAt: null, salaryId: salaryId ?? { not: null } }, include: INCLUDE, orderBy: [{ createdAt: 'asc' }, { salaryPart: 'asc' }, { id: 'asc' }] });
    return rows.map(toExpense);
  }

  /** Writes the parts of one salary together or not at all. `decide` sees them as they are stored, under the lock of the store and of each part. */
  async writeSalary(storeId: string, userId: string | null, today: string, { salaryId, clientRequestId }: { salaryId: string; clientRequestId: string | null }, starter: GroupRow | null, decide: (rows: ExpenseRow[]) => { changes: Array<{ id: string; change: ExpenseChange }>; creates: NewExpense[] }): Promise<{ status: 'DONE' | 'EXISTING' | 'TOO_MANY' | 'TOO_MANY_IN_ALL'; salaryId: string }> {
    return prisma.$transaction(async (tx) => {
      await this.lockStore(tx, storeId);
      if (clientRequestId !== null) {
        const existing = await tx.expense.findFirst({ where: { storeId, clientRequestId }, select: { salaryId: true } });
        if (existing) return { status: 'EXISTING' as const, salaryId: existing.salaryId ?? salaryId };
      }
      await tx.$queryRaw`SELECT "id" FROM "Expense" WHERE "storeId" = ${storeId}::uuid AND "salaryId" = ${salaryId}::uuid ORDER BY "id" FOR UPDATE`;
      const rows = await tx.expense.findMany({ where: { storeId, salaryId, voidedAt: null }, include: INCLUDE, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
      const { changes, creates } = decide(rows.map(toExpense));
      if (creates.length > 0) {
        if ((await tx.expense.count({ where: { storeId, ...active(today) } })) + creates.length > MAX_ACTIVE_EXPENSES) return { status: 'TOO_MANY' as const, salaryId };
        if ((await tx.expense.count({ where: { storeId, voidedAt: null } })) + creates.length > MAX_EXPENSES) return { status: 'TOO_MANY_IN_ALL' as const, salaryId };
        await this.writeStarter(tx, storeId, starter);
        for (const input of creates) await this.insert(tx, storeId, input);
      }
      for (const { id, change } of changes) await this.apply(tx, storeId, id, userId, change, null);
      return { status: 'DONE' as const, salaryId };
    });
  }

  private async apply(tx: Tx, storeId: string, id: string, userId: string | null, next: ExpenseChange, starter: GroupRow | null) {
    if (next.versions) {
      await this.writeStarter(tx, storeId, starter);
      // Written anew: a new payment day can move the period of several versions at once, and each period is unique.
      const made = new Map((await tx.expenseVersion.findMany({ where: { storeId, expenseId: id }, select: { version: true, createdAt: true, createdByUserId: true } })).map((v) => [v.version, v]));
      await tx.expenseVersion.deleteMany({ where: { storeId, expenseId: id } });
      await tx.expenseVersion.createMany({ data: next.versions.map((v) => ({ storeId, expenseId: id, createdByUserId: userId, ...made.get(v.version), ...v })) });
    }
    if (next.payment) await this.writePayment(tx, storeId, id, userId, next.payment);
    await tx.expense.updateMany({ where: { id, storeId }, data: { ...next.header, updatedAt: new Date() } });
  }

  /** A payment with nothing left to store has no row. */
  private async writePayment(tx: Tx, storeId: string, expenseId: string, userId: string | null, { periodStart, ...data }: StoredPayment) {
    await tx.expensePayment.deleteMany({ where: { storeId, expenseId, periodStart } });
    if (data.plannedAmount !== null || data.skipped || data.paidDate !== null) await tx.expensePayment.create({ data: { storeId, expenseId, periodStart, updatedByUserId: userId, ...data } });
  }
}
