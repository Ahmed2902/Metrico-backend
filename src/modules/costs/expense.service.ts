import { AppError } from '../../errors/app-error.js';
import { addDateDays } from '../../lib/store-dates.js';
import { expenseGroupsService, type ExpenseGroupsService } from './expense-groups.service.js';
import { expenseHints, type HintSources } from './expense-hints.js';
import { expenseReadService, type CostContext, type ExpenseReadService } from './expense-read.service.js';
import { applyChange, dayOfMonth, earliestEndDate, endAllowed, findPayment, firstOfMonth, firstVersion, lastPayment, paymentStatus, paymentsOf, paymentsUntil, type ChangeError, type PlannedPayment, type PlanVersion } from './expense-schedule.js';
import { answerPayment, monthTotals, partOf, partsBy, type PaymentAnswer } from './expense-views.js';
import type { ExpenseChangeInput, ExpenseCreateInput, ExpenseInput, ExpenseListQuery, ExpensePaidInput, ExpensePatchInput, PaymentChangeInput, PaymentDayInput, PaymentListQuery } from './expense.schema.js';
import { ExpenseRepository, MAX_ACTIVE_EXPENSES, MAX_EXPENSES, type CreateResult, type DepartmentRow, type ExpenseChange, type ExpenseRow, type GroupRow, type NewExpense } from './expense.repository.js';
import type { FixedCostRow } from './operating-cost.repository.js';
import { operatingCostService, type OperatingCostService } from './operating-cost.service.js';
import { addMonths, daysInMonth, fixedActiveInMonth, minorDigits, monthOf } from './operating-costs.js';

type Names = { groups: Map<string, GroupRow>; departments: Map<string, DepartmentRow> };
type HintInputs = { sources: HintSources; names: Array<{ id: string; name: string }> };
const PREVIEW_PAYMENTS = 6;

const CHANGE_ERRORS: Record<ChangeError, [string, number]> = {
  EXPENSE_CHANGE_IN_PAST: ['A change cannot start before the current month: earlier months keep their numbers', 400],
  EXPENSE_CHANGE_AFTER_END: ['With that payment day a payment falls after the end of the expense. Move the end first', 409],
  EXPENSE_NO_PAYMENT_LEFT: ['There is no payment on or after that day', 409],
  EXPENSE_PAYMENT_PAID: ['A payment that is marked paid would change. Undo "paid" first, or let the change start later', 409],
  EXPENSE_PAYMENT_CHANGED: ['One payment has its own amount in the old currency. Set that payment back to the plan first', 409],
};
const notFound = () => new AppError('Expense not found', 404, 'EXPENSE_NOT_FOUND');
const paymentNotFound = () => new AppError('That expense has no payment for that period', 404, 'EXPENSE_PAYMENT_NOT_FOUND');
const markedPaid = () => new AppError('A payment is marked paid. Undo "paid" first', 409, 'EXPENSE_PAYMENT_PAID');

/** The version in effect: the last one that has begun, or the first when none has. */
const currentVersion = <V extends { fromDate: string }>(versions: readonly V[], today: string): V => versions.filter((v) => v.fromDate <= today).at(-1) ?? versions[0]!;
const isPaidByHand = (row: ExpenseRow) => row.payments.some((p) => p.paidDate !== null);

/** Expenses as the merchant enters and changes them (AHM-324, docs/EXPENSES.md). Dates and rules are in expense-schedule.ts. */
export class ExpenseService {
  constructor(
    private readonly repository: ExpenseRepository = new ExpenseRepository(),
    private readonly reader: Pick<ExpenseReadService, 'enabled' | 'context' | 'value' | 'profitCharges'> = expenseReadService,
    private readonly labels: Pick<ExpenseGroupsService, 'all'> = expenseGroupsService,
    private readonly costs: Pick<OperatingCostService, 'listFixed' | 'fixedHistory' | 'operating' | 'fixedCostMonths'> = operatingCostService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  enabled(storeId: string): Promise<boolean> {
    return this.reader.enabled(storeId);
  }

  async requireEnabled(storeId: string): Promise<void> {
    if (!(await this.reader.enabled(storeId))) throw new AppError('Expenses are not switched on for this store', 404, 'EXPENSES_NOT_ENABLED');
  }

  // --- reads --------------------------------------------------------------------------------------------------------

  async list(storeId: string, query: ExpenseListQuery) {
    const context = await this.reader.context(storeId);
    const { groupId, departmentId } = query;
    const matches = groupId || departmentId ? (versions: Array<{ fromDate: string; groupId: string | null; departmentId: string | null }>) => {
      const version = currentVersion(versions, context.today);
      return (!groupId || version.groupId === groupId) && (!departmentId || version.departmentId === departmentId);
    } : undefined;
    const [{ total, rows }, old] = await Promise.all([
      this.repository.list(storeId, context.today, { state: query.state, kind: query.kind, matches }, { skip: (query.page - 1) * query.limit, take: query.limit }),
      this.oldCosts(storeId, context.today),
    ]);
    return {
      currency: context.currency,
      today: context.today,
      items: await this.answers(storeId, rows, context, old),
      withoutPaymentDay: old.map(({ costKey, name, category, amount, currencyCode }) => ({ costKey, name, category, amount, currency: currencyCode })),
      pagination: { page: query.page, limit: query.limit, total, pages: Math.ceil(total / query.limit) },
    };
  }

  async read(storeId: string, id: string) {
    const row = await this.repository.find(storeId, id);
    if (!row) throw notFound();
    const names = await this.labels.all(storeId);
    const created = new Map(row.versionDates.map((v) => [v.version, v.createdAt]));
    return {
      ...(await this.answer(storeId, row)),
      versions: row.versions.map((v) => ({ version: v.version, fromDate: v.fromDate, fromPeriodStart: v.fromPeriodStart, amount: v.amount, currencyCode: v.currencyCode, payDay: v.payDay, groupId: v.groupId, groupName: (v.groupId && names.groups.get(v.groupId)?.name) || null, departmentId: v.departmentId, departmentName: (v.departmentId && names.departments.get(v.departmentId)?.name) || null, createdAt: created.get(v.version)?.toISOString() ?? null })),
    };
  }

  /** Nothing is saved. */
  async preview(storeId: string, input: ExpenseInput) {
    const context = await this.reader.context(storeId);
    const { row, names } = await this.draft(storeId, input, context);
    const payments: PlannedPayment[] = [];
    for (const payment of paymentsOf(row, context.today)) {
      if (payments.length === PREVIEW_PAYMENTS) break;
      if (payment.date >= context.today) payments.push(payment);
    }
    const [valued, past, hints] = await Promise.all([this.reader.value(payments.map((payment) => ({ expense: row, payment })), context), this.pastMonths(row, context, names), this.hintInputs(storeId, context.today)]);
    const amounts = [...past.values()];
    return {
      payments: valued.map(answerPayment),
      lastPayment: lastPayment(row),
      pastMonths: { count: past.size, amount: amounts.some((a) => a === null) ? null : this.round(amounts.reduce<number>((s, a) => s + a!, 0), context) },
      hints: this.hintsOf(row, hints),
    };
  }

  /** The payments of a period by their planned day, or every late one. */
  async payments(storeId: string, query: PaymentListQuery) {
    const context = await this.reader.context(storeId);
    const { today } = context;
    const { from = '0000-01-01', to = today } = query;
    const rows = query.status === 'LATE' ? await this.repository.tracked(storeId, query.expenseId) : await this.repository.between(storeId, to, from, query.expenseId);
    const found = rows.flatMap((expense) =>
      paymentsUntil(expense, to, query.from ?? expense.trackPaymentsFrom ?? '')
        .filter((payment) => payment.date >= from && payment.date <= to && (!query.status || paymentStatus(expense, payment, today).status === query.status))
        .map((payment) => ({ expense, payment })),
    );
    found.sort((a, b) => a.payment.date.localeCompare(b.payment.date) || a.expense.name.localeCompare(b.expense.name) || a.expense.id.localeCompare(b.expense.id));
    const skip = (query.page - 1) * query.limit;
    return {
      currency: context.currency,
      items: (await this.reader.value(found.slice(skip, skip + query.limit), context)).map(answerPayment),
      pagination: { page: query.page, limit: query.limit, total: found.length, pages: Math.ceil(found.length / query.limit) },
    };
  }

  /**
   * One month in two ways that differ on purpose: the payments whose planned day is in it, and `cost`, what its days cost. A
   * yearly 12,000 paid in January is 12,000 of payments and 1,000 of cost. Without a month: the current one of the store.
   */
  async month(storeId: string, asked?: string) {
    const context = await this.reader.context(storeId);
    const month = asked ?? monthOf(context.today);
    const range = { from: `${month}-01`, to: `${month}-${String(daysInMonth(month)).padStart(2, '0')}` };
    const [rows, names, operating] = await Promise.all([this.repository.between(storeId, range.to, range.from), this.labels.all(storeId), this.costs.operating(storeId, { ...range, days: 1 })]);
    const payments = await this.reader.value(rows.flatMap((expense) => paymentsUntil(expense, range.to, range.from).filter((p) => p.date >= range.from && p.date <= range.to).map((payment) => ({ expense, payment }))), context);
    const expenses = payments.filter((p) => p.expense.kind === 'EXPENSE');
    const known = operating.totals.total;
    return {
      month,
      currency: context.currency,
      expenses: partOf(expenses, context.unit),
      cashOnly: partOf(payments.filter((p) => p.expense.kind === 'CASH_ONLY'), context.unit),
      cost: { total: operating.complete ? known : null, knownTotal: known, notConverted: operating.unavailable.length },
      groups: partsBy(expenses, context.unit, (p) => names.groups.get(p.payment.version.groupId ?? '') ?? null),
      departments: partsBy(expenses, context.unit, (p) => names.departments.get(p.payment.version.departmentId ?? '') ?? null),
    };
  }

  // --- writes -------------------------------------------------------------------------------------------------------

  async create(storeId: string, userId: string | null, input: ExpenseCreateInput) {
    const context = await this.reader.context(storeId);
    const { row, starter } = await this.draft(storeId, input, context);
    const result = this.created(await this.repository.create(storeId, { ...this.header(row), clientRequestId: input.clientRequestId ?? null, createdByUserId: userId }, context.today, starter));
    return { created: result.status === 'CREATED', expense: await this.answer(storeId, result.row) };
  }

  async patch(storeId: string, userId: string | null, id: string, input: ExpensePatchInput) {
    const { today } = await this.reader.context(storeId);
    return this.change(storeId, userId, id, (row) => ({
      header: {
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.paidTo === undefined ? {} : { paidTo: input.paidTo }),
        ...(input.notes === undefined ? {} : { notes: input.notes }),
        ...(input.vatPercent === undefined ? {} : { vatPercent: input.vatPercent }),
        ...(input.vatOnTop === undefined ? {} : { vatOnTop: input.vatOnTop }),
        // Switching it on makes nothing late from before today. It stays as it was when it is on already.
        ...(input.trackPayments === undefined ? {} : { trackPaymentsFrom: input.trackPayments ? (row.trackPaymentsFrom ?? today) : null }),
      },
    }));
  }

  async changePlan(storeId: string, userId: string | null, id: string, input: ExpenseChangeInput) {
    const context = await this.reader.context(storeId);
    const names = await this.labels.all(storeId);
    const starter = input.groupId ? this.starterOf(names, input.groupId) : null;
    return this.change(
      storeId,
      userId,
      id,
      (row) => {
        const { versions, before, after } = this.planChange(row, input, context.today);
        this.checkLabels(names, { groupId: after.groupId === before.groupId ? null : after.groupId, departmentId: after.departmentId === before.departmentId ? null : after.departmentId });
        return { versions };
      },
      starter,
    );
  }

  /** What a change of the plan makes of the versions, or why it cannot be. */
  planChange(row: ExpenseRow, input: ExpenseChangeInput, today: string) {
    if (input.payDay !== undefined && row.versions[0]!.payDay === null) throw new AppError('Only a monthly, quarterly or yearly expense has a payment day', 400, 'EXPENSE_NO_PAY_DAY');
    const result = applyChange(row, input, today);
    if ('error' in result) throw new AppError(...CHANGE_ERRORS[result.error], result.error);
    const before = row.versions.filter((v) => v.fromPeriodStart <= result.fromPeriodStart).at(-1)!;
    const after = result.versions.find((v) => v.fromPeriodStart === result.fromPeriodStart)!;
    this.checkAmount(after);
    return { versions: result.versions, before, after };
  }

  /** Nothing is saved: what an end on a day would mean. */
  async endCheck(storeId: string, id: string, endDate: string) {
    const [{ today }, row] = await Promise.all([this.reader.context(storeId), this.repository.find(storeId, id)]);
    if (!row) throw notFound();
    const allowed = row.voidedAt === null && endDate >= row.startDate && endAllowed(row, endDate, today);
    return { allowed, earliestEndDate: earliestEndDate(row, today), lastPayment: endDate >= row.startDate ? lastPayment({ ...row, endDate }) : null };
  }

  async end(storeId: string, userId: string | null, id: string, endDate: string) {
    const { today } = await this.reader.context(storeId);
    return this.change(storeId, userId, id, (row) => this.endChange(row, endDate, today));
  }

  endChange(row: ExpenseRow, endDate: string, today: string): ExpenseChange {
    if (row.repeat === 'ONCE') throw new AppError('An expense that is paid once has no end', 409, 'EXPENSE_PAID_ONCE');
    const earliest = earliestEndDate(row, today);
    if (endDate < earliest) throw new AppError(`The earliest end is ${earliest}: an earlier one would drop a payment for a month already over, or one that is marked paid`, 400, 'EXPENSE_END_TOO_EARLY', { earliestEndDate: earliest });
    if (!endAllowed(row, endDate, today)) throw new AppError('That expense has ended. A later end would add a cost to a month already over: add a new expense instead', 409, 'EXPENSE_ENDED');
    return { header: { endDate } };
  }

  /** Nothing is saved: whether it can be removed, and what that changes in the months already over. */
  async removal(storeId: string, id: string) {
    const [context, row] = await Promise.all([this.reader.context(storeId), this.repository.find(storeId, id)]);
    if (!row) throw notFound();
    this.refuseRemoved(row);
    const leaves = await this.pastMonths(row, context, await this.labels.all(storeId));
    let restoresOldCost: { name: string; amount: number; currency: string } | null = null;
    if (row.replacesFixedCostKey) {
      const thisMonth = monthOf(context.today);
      const [history, old] = await Promise.all([this.costs.fixedHistory(storeId, row.replacesFixedCostKey), this.costs.fixedCostMonths(storeId, row.replacesFixedCostKey, row.replacesFromMonth!, addMonths(thisMonth, -1))]);
      // The old cost takes the place of the expense in those months too: only the difference leaves them.
      for (const [month, amount] of old) {
        const leaving = leaves.has(month) ? leaves.get(month)! : 0;
        leaves.set(month, leaving === null || amount === null ? null : this.round(leaving - amount, context));
      }
      const back = history.find((r) => fixedActiveInMonth(r, thisMonth)) ?? history.find((r) => r.startMonth > thisMonth);
      restoresOldCost = back ? { name: back.name, amount: back.amount, currency: back.currencyCode } : null;
    }
    const allowed = !isPaidByHand(row);
    const pastMonths = [...leaves].filter(([, amount]) => amount !== 0).sort(([a], [b]) => a.localeCompare(b)).map(([month, amount]) => ({ month, amount }));
    return { allowed, reason: allowed ? null : ('PAYMENT_MARKED_PAID' as const), pastMonths, restoresOldCost };
  }

  /** It counts nowhere from now on, also not in past months. The row stays as history. */
  async remove(storeId: string, userId: string | null, id: string) {
    return this.change(storeId, userId, id, (row) => this.removeChange(row, userId));
  }

  removeChange(row: ExpenseRow, userId: string | null): ExpenseChange {
    if (isPaidByHand(row)) throw markedPaid();
    return { header: { voidedAt: this.now(), voidedByUserId: userId } };
  }

  /** The group salaries go in: the starter, also when it was renamed. */
  async salariesGroup(storeId: string): Promise<string> {
    return [...(await this.labels.all(storeId)).groups.values()].find((g) => g.starterKey === 'SALARIES')!.id;
  }

  async changePayment(storeId: string, userId: string | null, id: string, periodStart: string, input: PaymentChangeInput) {
    return this.writePayment(storeId, userId, id, periodStart, (payment) => {
      if (payment.stored?.paidDate) throw markedPaid();
      if ('amount' in input) this.checkAmount({ amount: input.amount, currencyCode: payment.version.currencyCode });
      return { periodStart, plannedAmount: 'amount' in input ? input.amount : null, skipped: 'skipped' in input, paidDate: null, paidAmount: null };
    });
  }

  /** Marked paid with its day and the real amount, or undone: the plan counts again. */
  async markPaid(storeId: string, userId: string | null, id: string, periodStart: string, input: ExpensePaidInput) {
    const { today } = await this.reader.context(storeId);
    if (input.paidDate !== null && input.paidDate > today) throw new AppError('A payment cannot be marked paid on a day that is still ahead', 400, 'EXPENSE_PAID_IN_FUTURE');
    return this.writePayment(storeId, userId, id, periodStart, (payment) => {
      const kept = { periodStart, plannedAmount: payment.stored?.plannedAmount ?? null, skipped: payment.stored?.skipped ?? false };
      if (input.paidDate === null) return { ...kept, paidDate: null, paidAmount: null };
      if (payment.stored?.paidDate) throw markedPaid();
      if (kept.skipped) throw new AppError('That payment is skipped. Choose "Do not skip" first', 409, 'EXPENSE_PAYMENT_SKIPPED');
      const amount = input.amount ?? payment.planned;
      this.checkAmount({ amount, currencyCode: payment.version.currencyCode });
      return { ...kept, paidDate: input.paidDate, paidAmount: amount };
    });
  }

  /**
   * Makes an expense out of an old monthly cost, from this month on, or from next month when the day has passed. The old record
   * is not touched: the readers stop counting it from that month. Its later changes and its end come along.
   */
  async setPaymentDay(storeId: string, userId: string | null, costKey: string, input: PaymentDayInput) {
    const context = await this.reader.context(storeId);
    const [history, names] = await Promise.all([this.costs.fixedHistory(storeId, costKey), this.labels.all(storeId)]);
    this.checkLabels(names, input);
    const thisMonth = monthOf(context.today);
    const open = dayOfMonth(thisMonth, input.payDay) >= context.today ? thisMonth : addMonths(thisMonth, 1);
    const from = history[0]!.startMonth > open ? history[0]!.startMonth : open;
    const kept = history.filter((r) => r.endMonth === null || r.endMonth >= from);
    const last = kept.at(-1);
    if (!last) throw new AppError('That cost has already ended', 409, 'FIXED_COST_ALREADY_ENDED');
    if (kept.some((r) => r.amount <= 0)) throw new AppError('A cost of 0 cannot become an expense. Give it an amount first', 409, 'FIXED_COST_WITHOUT_AMOUNT');
    const startDate = `${from}-01`;
    const versions = kept.map((r: FixedCostRow, i): PlanVersion => {
      const month = i === 0 ? startDate : `${r.startMonth}-01`;
      return { version: i + 1, fromDate: month, fromPeriodStart: month, amount: r.amount, currencyCode: r.currencyCode, payDay: input.payDay, groupId: input.groupId, departmentId: input.departmentId };
    });
    const result = await this.repository.create(
      storeId,
      { clientRequestId: null, kind: 'EXPENSE', repeat: 'MONTHLY', coversMonth: 'SAME', name: last.name, paidTo: null, notes: last.notes, vatPercent: null, vatOnTop: false, startDate, endDate: last.endMonth === null ? null : dayOfMonth(last.endMonth, 31), trackPaymentsFrom: input.trackPayments ? context.today : null, replacesFixedCostKey: costKey, replacesFromMonth: from, createdByUserId: userId, versions },
      context.today,
      this.starterOf(names, input.groupId),
      { costKey, history },
    );
    return this.answer(storeId, this.created(result).row);
  }

  // --- helpers ------------------------------------------------------------------------------------------------------

  private round = (value: number, context: CostContext) => Math.round(value * context.unit) / context.unit;

  /** A result that is a refusal is thrown. */
  created(result: CreateResult) {
    if (result.status === 'TOO_MANY') throw new AppError(`There can be at most ${MAX_ACTIVE_EXPENSES} expenses that go on. End or remove one first`, 409, 'EXPENSE_LIMIT');
    if (result.status === 'TOO_MANY_IN_ALL') throw new AppError(`There can be at most ${MAX_EXPENSES} expenses, ended ones included. Remove some first`, 409, 'EXPENSE_LIMIT');
    if (result.status === 'OLD_COST_CHANGED') throw new AppError('That cost was changed a moment ago. Look at it and try again', 409, 'FIXED_COST_CHANGED');
    if (result.status === 'ALREADY_REPLACED') throw new AppError('That cost has a payment day already', 409, 'FIXED_COST_MOVED');
    return result;
  }

  private async change(storeId: string, userId: string | null, id: string, decide: (row: ExpenseRow) => ExpenseChange, starter: GroupRow | null = null) {
    const row = await this.repository.change(
      storeId,
      id,
      userId,
      (current) => {
        this.refuseRemoved(current);
        return decide(current);
      },
      starter,
    );
    if (!row) throw notFound();
    return this.answer(storeId, row);
  }

  private async writePayment(storeId: string, userId: string | null, id: string, periodStart: string, decide: (payment: PlannedPayment) => NonNullable<ExpenseChange['payment']>): Promise<PaymentAnswer> {
    const row = await this.repository.change(storeId, id, userId, (current) => {
      this.refuseRemoved(current);
      const payment = findPayment(current, periodStart);
      if (!payment) throw paymentNotFound();
      return { payment: decide(payment) };
    });
    if (!row) throw notFound();
    const [valued] = await this.reader.value([{ expense: row, payment: findPayment(row, periodStart)! }], await this.reader.context(storeId));
    return answerPayment(valued!);
  }

  private refuseRemoved(row: ExpenseRow) {
    if (row.voidedAt !== null) throw new AppError('That expense was removed', 409, 'EXPENSE_REMOVED');
  }

  /** The database would keep more decimals than the currency has, and the days would not add up to what was entered. */
  private checkAmount({ amount, currencyCode }: { amount: number; currencyCode: string }) {
    const unit = 10 ** minorDigits(currencyCode);
    if (Math.abs(Math.round(amount * unit) / unit - amount) > 1e-9 || Math.round(amount * unit) === 0) throw new AppError(`An amount in ${currencyCode} has at most ${minorDigits(currencyCode)} decimals`, 400, 'EXPENSE_AMOUNT_DECIMALS');
  }

  /** A group or department that is chosen now must exist and not be archived. */
  private checkLabels(names: Names, chosen: { groupId: string | null; departmentId: string | null }) {
    for (const [id, rows, word, code] of [[chosen.groupId, names.groups, 'group', 'EXPENSE_GROUP'], [chosen.departmentId, names.departments, 'department', 'EXPENSE_DEPARTMENT']] as const) {
      if (id === null) continue;
      const row = rows.get(id);
      if (!row) throw new AppError(`That ${word} was not found`, 404, `${code}_NOT_FOUND`);
      if (row.archivedAt !== null) throw new AppError(`That ${word} is archived. Choose another one`, 409, `${code}_ARCHIVED`);
    }
  }

  private starterOf(names: Names, groupId: string | null): GroupRow | null {
    const group = groupId === null ? undefined : names.groups.get(groupId);
    return group?.starterKey ? group : null;
  }

  /** The expense an input would make, not saved. */
  async draft(storeId: string, input: ExpenseInput, context: CostContext, { archivedLabels = false } = {}) {
    const names = await this.labels.all(storeId);
    if (!archivedLabels) this.checkLabels(names, input);
    const currencyCode = input.currencyCode ?? context.currency;
    this.checkAmount({ amount: input.amount, currencyCode });
    const { startDate, repeat } = input;
    const once = repeat === 'ONCE';
    const row: ExpenseRow = {
      id: '00000000-0000-0000-0000-000000000000',
      name: input.name,
      kind: input.kind,
      repeat,
      coversMonth: input.coversMonth,
      startDate,
      endDate: once ? startDate : input.endDate,
      // Nothing from before today is late, except a single bill that is entered after its day.
      trackPaymentsFrom: !input.trackPayments ? null : once && startDate < context.today ? startDate : context.today,
      versions: [firstVersion({ ...input, currencyCode })],
      payments: [],
      paidTo: input.paidTo,
      notes: input.notes,
      vatPercent: input.vatPercent ?? null,
      vatOnTop: input.vatOnTop ?? false,
      clientRequestId: null,
      salaryId: null,
      salaryPart: null, salaryNone: [],
      replacesFixedCostKey: null,
      replacesFromMonth: null,
      voidedAt: null,
      createdAt: this.now(),
      versionDates: [],
    };
    return { row, names, starter: this.starterOf(names, input.groupId) };
  }

  header(row: ExpenseRow): Omit<NewExpense, 'clientRequestId' | 'createdByUserId' | 'salaryId' | 'salaryPart'> {
    const { kind, repeat, coversMonth, name, paidTo, notes, vatPercent, vatOnTop, startDate, endDate, trackPaymentsFrom, replacesFixedCostKey, replacesFromMonth, versions } = row;
    return { kind, repeat, coversMonth, name, paidTo, notes, vatPercent, vatOnTop, startDate, endDate, trackPaymentsFrom, replacesFixedCostKey, replacesFromMonth, versions: [...versions] };
  }

  /** What an expense costs in each month before the current one. Null: it could not be converted. */
  private async pastMonths(row: ExpenseRow, context: CostContext, names: Names): Promise<Map<string, number | null>> {
    const before = firstOfMonth(context.today);
    const charges = await this.reader.profitCharges([row], { from: '0000-01-01', to: addDateDays(before, -1) }, context, names);
    return monthTotals(charges, before, context.unit);
  }

  /** Old monthly costs that go on and have no payment day yet, as they are now or will start. */
  private async oldCosts(storeId: string, today: string): Promise<FixedCostRow[]> {
    const month = monthOf(today);
    const [heads, moved] = await Promise.all([this.costs.listFixed(storeId), this.repository.movedCosts(storeId)]);
    const open = heads.filter((h) => !moved.has(h.costKey) && (h.endMonth === null || h.endMonth >= month));
    return Promise.all(open.map(async (head) => (head.version === 1 || head.startMonth <= month ? head : ((await this.costs.fixedHistory(storeId, head.costKey)).find((r) => fixedActiveInMonth(r, month)) ?? head))));
  }

  private async hintInputs(storeId: string, today: string, old?: FixedCostRow[]): Promise<HintInputs> {
    const [sources, names, costs] = await Promise.all([this.repository.countedElsewhere(storeId), this.repository.activeNames(storeId, today), old ?? this.oldCosts(storeId, today)]);
    return { sources, names: [...names, ...costs.map((c) => ({ id: c.costKey, name: c.name }))] };
  }

  /** Stock, ads and fees are costs: money that is cash only is not counted a second time in profit. */
  private hintsOf(row: ExpenseRow, { sources, names }: HintInputs) {
    return expenseHints(row.name, sources, names.filter((n) => n.id !== row.id).map((n) => n.name));
  }

  private async answer(storeId: string, row: ExpenseRow) {
    return (await this.answers(storeId, [row], await this.reader.context(storeId)))[0]!;
  }

  async answers(storeId: string, rows: readonly ExpenseRow[], context: CostContext, old?: FixedCostRow[]) {
    if (rows.length === 0) return [];
    const { today } = context;
    const [names, hints] = await Promise.all([this.labels.all(storeId), this.hintInputs(storeId, today, old)]);
    return Promise.all(
      rows.map(async (row) => {
        const version = currentVersion(row.versions, today);
        const change = row.versions.find((v) => v.fromDate > today && v !== version && findPayment(row, v.fromPeriodStart) !== null);
        const next = row.voidedAt === null ? nextPayment(row, today) : null;
        const group = version.groupId ? names.groups.get(version.groupId) : undefined;
        const ended = row.endDate !== null && row.endDate < today;
        return {
          id: row.id,
          name: row.name,
          kind: row.kind,
          amount: version.amount,
          currencyCode: version.currencyCode,
          groupId: version.groupId,
          departmentId: version.departmentId,
          paidTo: row.paidTo,
          notes: row.notes,
          vatPercent: row.vatPercent,
          vatOnTop: row.vatOnTop,
          salaryId: row.salaryId,
          salaryPart: row.salaryPart,
          repeat: row.repeat,
          payDay: version.payDay,
          coversMonth: row.coversMonth,
          startDate: row.startDate,
          endDate: row.repeat === 'ONCE' ? null : row.endDate,
          trackPayments: row.trackPaymentsFrom !== null,
          category: (group?.category ?? null) as 'OPERATIONS' | 'MARKETING' | 'OTHER' | null,
          groupName: group?.name ?? null,
          departmentName: (version.departmentId && names.departments.get(version.departmentId)?.name) || null,
          state: row.voidedAt !== null ? ('REMOVED' as const) : ended ? ('ENDED' as const) : ('ACTIVE' as const),
          nextPayment: next ? answerPayment((await this.reader.value([{ expense: row, payment: next }], context))[0]!) : null,
          nextChange: change ? { fromDate: change.fromDate, amount: change.amount } : null,
          canRemove: row.voidedAt === null && !isPaidByHand(row),
          lastPayment: lastPayment(row),
          hints: row.voidedAt === null ? this.hintsOf(row, hints) : [],
        };
      }),
    );
  }
}
export type ExpenseAnswer = Awaited<ReturnType<ExpenseService['patch']>>;

/** The first payment that still has to be made, a late one included. */
function nextPayment(row: ExpenseRow, today: string): PlannedPayment | null {
  for (const payment of paymentsOf(row, row.trackPaymentsFrom !== null && row.trackPaymentsFrom < today ? row.trackPaymentsFrom : today)) if (!['PAID', 'SKIPPED'].includes(paymentStatus(row, payment, today).status)) return payment;
  return null;
}

export const expenseService = new ExpenseService();
