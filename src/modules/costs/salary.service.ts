import { randomUUID } from 'node:crypto';

import { AppError } from '../../errors/app-error.js';
import { expenseReadService, type CostContext, type ExpenseReadService } from './expense-read.service.js';
import { findPayment } from './expense-schedule.js';
import type { ExpenseInput } from './expense.schema.js';
import { expenseService, type ExpenseAnswer, type ExpenseService } from './expense.service.js';
import { ExpenseRepository, type ExpenseChange, type ExpenseRow, type NewExpense } from './expense.repository.js';
import { addMonths, minorDigits, monthOf } from './operating-costs.js';
import { endOfPart, insuranceOn, monthOfEnd, partName, SALARY_PARTS, salaryParts, startOfPart, type InsuranceQuery, type SalaryAmounts, type SalaryChangeInput, type SalaryCreateInput, type SalaryInput, type SalaryPart } from './salary.js';

type Schedule = SalaryInput['pay'];
const notFound = () => new AppError('Salary not found', 404, 'SALARY_NOT_FOUND');
/** Null while it goes on. */
const lastMonthOf = (row: ExpenseRow) => (row.endDate === null ? null : monthOfEnd(row.endDate, row.coversMonth));
const unitOf = (currency: string) => 10 ** minorDigits(currency);
const PAID_TO: Record<SalaryPart, string | null> = { PAY: null, INCOME_TAX: 'Tax authority', EMPLOYEE_INSURANCE: 'Social insurance', COMPANY_INSURANCE: 'Social insurance' };

/**
 * A salary typed once (AHM-330, docs/EXPENSES.md "Salaries"): the pay, the income tax and the two shares of social insurance are each an
 * expense with its own payment day. Profit, cash, months and VAT read them as any other expense. All parts are written together or not at all.
 */
export class SalaryService {
  constructor(
    private readonly repository: Pick<ExpenseRepository, 'salaries' | 'writeSalary'> = new ExpenseRepository(),
    private readonly expenses: Pick<ExpenseService, 'draft' | 'header' | 'answers' | 'preview' | 'planChange' | 'endChange' | 'removeChange' | 'salariesGroup' | 'created'> = expenseService,
    private readonly reader: Pick<ExpenseReadService, 'context'> = expenseReadService,
  ) {}

  /** The insurance on a wage by the rates of the country. `available` is false when Metrico has none for the currency. */
  async insurance(storeId: string, query: InsuranceQuery) {
    const { currency, today } = await this.reader.context(storeId);
    const code = query.currencyCode ?? currency;
    const answer = insuranceOn(query, code, unitOf(code), today);
    return answer ? { available: true as const, ...answer } : { available: false as const, currency: code };
  }

  /** Nothing is saved. */
  async preview(storeId: string, input: SalaryInput) {
    const { currency } = await this.reader.context(storeId);
    const code = input.currencyCode ?? currency;
    const { parts, total, notEntered } = this.amounts(input, code);
    const groupId = await this.expenses.salariesGroup(storeId);
    const previews = await Promise.all(SALARY_PARTS.filter((part) => parts[part] > 0).map(async (part) => ({ part, amount: parts[part], ...(await this.expenses.preview(storeId, this.expenseOf(input, part, parts[part], groupId))) })));
    return { currency: code, gross: input.gross, pay: parts.PAY, total, notEntered, parts: previews };
  }

  async create(storeId: string, userId: string | null, input: SalaryCreateInput) {
    const context = await this.reader.context(storeId);
    const { parts, none } = this.amounts(input, input.currencyCode ?? context.currency);
    const groupId = await this.expenses.salariesGroup(storeId);
    const salaryId = randomUUID();
    const drafts = await Promise.all(SALARY_PARTS.filter((part) => parts[part] > 0).map(async (part) => ({ part, ...(await this.expenses.draft(storeId, this.expenseOf(input, part, parts[part], groupId), context)) })));
    const creates = drafts.map(({ part, row }): NewExpense => ({ ...this.expenses.header(row), salaryId, salaryPart: part, salaryNone: part === 'PAY' ? none : [], clientRequestId: part === 'PAY' ? (input.clientRequestId ?? null) : null, createdByUserId: userId }));
    const result = await this.repository.writeSalary(storeId, userId, context.today, { salaryId, clientRequestId: input.clientRequestId ?? null }, drafts[0]!.starter, () => ({ changes: [], creates }));
    this.refuse(result.status);
    return { created: result.status === 'DONE', salary: await this.read(storeId, result.salaryId) };
  }

  async list(storeId: string, state?: 'ACTIVE' | 'ENDED') {
    const context = await this.reader.context(storeId);
    const rows = await this.repository.salaries(storeId);
    const items = (await this.answer(storeId, rows, context)).filter((s) => !state || s.state === state);
    return { currency: context.currency, today: context.today, items };
  }

  async read(storeId: string, id: string) {
    const [salary] = await this.answer(storeId, await this.repository.salaries(storeId, id), await this.reader.context(storeId));
    if (!salary) throw notFound();
    return salary;
  }

  /** New amounts from a month on. A part that is new gets its expense, one that falls away ends with the month before. */
  async change(storeId: string, userId: string | null, id: string, input: SalaryChangeInput) {
    const context = await this.reader.context(storeId);
    if (input.fromMonth < monthOf(context.today)) throw new AppError('A change cannot start before the current month: earlier months keep their numbers', 400, 'EXPENSE_CHANGE_IN_PAST');
    const first = (await this.repository.salaries(storeId, id)).find((r) => r.salaryPart === 'PAY');
    if (!first) throw notFound();
    const version = first.versions.at(-1)!;
    const { parts, none } = this.amounts(input, version.currencyCode);
    const base: SalaryInput = {
      ...input, name: first.name, currencyCode: version.currencyCode, departmentId: null, paidTo: first.paidTo, notes: first.notes, lastMonth: null, trackPayments: first.trackPaymentsFrom !== null,
      pay: { payDay: version.payDay ?? 28, coversMonth: first.coversMonth }, tax: input.tax ?? { payDay: 15, coversMonth: 'BEFORE' }, insurance: input.insurance ?? { payDay: 15, coversMonth: 'BEFORE' },
    };
    const fresh = await Promise.all(SALARY_PARTS.filter((part) => part !== 'PAY' && parts[part] > 0).map(async (part) => ({ part, ...(await this.expenses.draft(storeId, this.expenseOf(base, part, parts[part], version.groupId!), context, { archivedLabels: true })) })));
    const fromDate = `${input.fromMonth}-01`;
    const result = await this.repository.writeSalary(storeId, userId, context.today, { salaryId: id, clientRequestId: null }, null, (rows) => {
      const changes: Array<{ id: string; change: ExpenseChange }> = rows.filter((r) => r.salaryPart === 'PAY').map((r) => ({ id: r.id, change: { header: { salaryNone: none } } }));
      const creates: NewExpense[] = [];
      if (rows.some((r) => r.salaryPart === 'PAY' && r.endDate !== null)) throw new AppError('This salary has an end. Add a new one for other amounts after it', 409, 'SALARY_ENDED');
      for (const part of SALARY_PARTS) {
        const open = rows.find((r) => r.salaryPart === part && (lastMonthOf(r) ?? '9999') >= input.fromMonth);
        if (!open) {
          const draft = fresh.find((f) => f.part === part);
          // The department follows the pay as it is at this moment.
          if (draft) creates.push({ ...this.expenses.header(draft.row), versions: draft.row.versions.map((v) => ({ ...v, departmentId: version.departmentId })), salaryId: id, salaryPart: part, clientRequestId: null, createdByUserId: userId });
        } else if (parts[part] === 0) changes.push({ id: open.id, change: this.endingWith(open, addMonths(input.fromMonth, -1), context) });
        else if (open.versions.some((v) => v.fromDate > fromDate) || findPayment(open, fromDate)?.version.amount !== parts[part]) changes.push({ id: open.id, change: this.expenses.planChange(open, { fromDate, amount: parts[part] }, context.today) });
      }
      return { changes, creates };
    });
    this.refuse(result.status);
    return this.read(storeId, id);
  }

  /** No part is paid for a month after the last one. */
  async end(storeId: string, userId: string | null, id: string, lastMonth: string) {
    const context = await this.reader.context(storeId);
    await this.writeOpen(storeId, userId, id, context, (row) => this.endingWith(row, lastMonth, context));
    return this.read(storeId, id);
  }

  /** It counts nowhere from now on, also not in past months. For a mistake; a salary that stops is ended. */
  async remove(storeId: string, userId: string | null, id: string) {
    await this.writeOpen(storeId, userId, id, await this.reader.context(storeId), (row) => this.expenses.removeChange(row, userId), true);
    return { id, removed: true as const };
  }

  // --- helpers ------------------------------------------------------------------------------------------------------

  private async writeOpen(storeId: string, userId: string | null, id: string, context: CostContext, decide: (row: ExpenseRow) => ExpenseChange, all = false) {
    const result = await this.repository.writeSalary(storeId, userId, context.today, { salaryId: id, clientRequestId: null }, null, (rows) => {
      if (rows.length === 0) throw notFound();
      // A part that fell away earlier keeps the end it has.
      const last = lastMonthOf(rows.find((r) => r.salaryPart === 'PAY') ?? rows[0]!);
      return { changes: rows.filter((r) => all || lastMonthOf(r) === last).map((row) => ({ id: row.id, change: decide(row) })), creates: [] };
    });
    this.refuse(result.status);
  }

  /** A part that has not begun by then is taken out. */
  private endingWith(row: ExpenseRow, lastMonth: string, context: CostContext): ExpenseChange {
    const endDate = endOfPart(lastMonth, row.coversMonth);
    return endDate < row.startDate ? this.expenses.removeChange(row, null) : this.expenses.endChange(row, endDate, context.today);
  }

  private refuse(status: string) {
    if (status !== 'DONE' && status !== 'EXISTING') this.expenses.created({ status } as never);
  }

  private amounts(input: SalaryAmounts, currency: string) {
    const unit = unitOf(currency);
    for (const value of [input.gross, input.incomeTax, input.employeeInsurance, input.companyInsurance])
      if (value !== null && Math.abs(Math.round(value * unit) / unit - value) > 1e-9) throw new AppError(`An amount in ${currency} has at most ${minorDigits(currency)} decimals`, 400, 'EXPENSE_AMOUNT_DECIMALS');
    const result = salaryParts(input, unit);
    if (result.parts.PAY <= 0) throw new AppError('Tax and insurance take the whole salary. Look at the amounts again', 400, 'SALARY_NOTHING_LEFT');
    return result;
  }

  private expenseOf(input: SalaryInput, part: SalaryPart, amount: number, groupId: string): ExpenseInput {
    const { payDay, coversMonth }: Schedule = part === 'PAY' ? input.pay : part === 'INCOME_TAX' ? input.tax : input.insurance;
    return {
      name: partName(input.name, part), kind: 'EXPENSE', amount, currencyCode: input.currencyCode, groupId, departmentId: input.departmentId, paidTo: part === 'PAY' ? input.paidTo : PAID_TO[part], notes: part === 'PAY' ? input.notes : null,
      repeat: 'MONTHLY', payDay, coversMonth, startDate: startOfPart(input.fromMonth, coversMonth), endDate: input.lastMonth === null ? null : endOfPart(input.lastMonth, coversMonth), trackPayments: input.trackPayments, vatPercent: 0, vatOnTop: false,
    };
  }

  /** One salary per id, in the order they were made. */
  private async answer(storeId: string, rows: readonly ExpenseRow[], context: CostContext) {
    const answers = await this.expenses.answers(storeId, rows, context);
    const bySalary = new Map<string, Array<{ row: ExpenseRow; answer: ExpenseAnswer }>>();
    rows.forEach((row, i) => bySalary.set(row.salaryId!, [...(bySalary.get(row.salaryId!) ?? []), { row, answer: answers[i]! }]));
    return [...bySalary].flatMap(([id, parts]) => {
      const pay = parts.find((p) => p.row.salaryPart === 'PAY');
      if (!pay) return [];
      const lastMonth = lastMonthOf(pay.row);
      // The tax and insurance of the last month are still to be paid after the last pay.
      const ended = parts.every((p) => p.answer.state !== 'ACTIVE');
      const part = (key: SalaryPart) => {
        // Not one that fell away before the salary did.
        const found = parts.filter((p) => p.row.salaryPart === key && (p.answer.state === 'ACTIVE' || lastMonthOf(p.row) === lastMonth)).at(-1);
        if (!found) return null;
        const { answer } = found;
        return { expenseId: answer.id, amount: answer.amount, payDay: answer.payDay, coversMonth: answer.coversMonth, fromMonth: monthOf(found.row.versions[0]!.fromPeriodStart), nextPayment: answer.nextPayment, nextChange: answer.nextChange };
      };
      const all = { pay: part('PAY')!, incomeTax: part('INCOME_TAX'), employeeInsurance: part('EMPLOYEE_INSURANCE'), companyInsurance: part('COMPANY_INSURANCE') };
      const unit = unitOf(pay.answer.currencyCode);
      const sum = (...list: Array<{ amount: number } | null>) => Math.round(list.reduce((s, p) => s + (p?.amount ?? 0), 0) * unit) / unit;
      const { name, departmentId, departmentName, paidTo, notes, currencyCode, trackPayments } = pay.answer;
      return [{
        id, name, departmentId, departmentName, paidTo, notes, currencyCode, trackPayments, state: ended ? ('ENDED' as const) : ('ACTIVE' as const),
        fromMonth: all.pay.fromMonth, lastMonth,
        ...all,
        /** The parts that are null because the merchant said there are none. Any other null is not entered. */
        none: SALARY_PARTS.filter((key) => pay.row.salaryNone.includes(key) && !part(key)),
        /** What the pay, the tax and the employee's insurance add up to, and with the company's share. Parts that are null are not in it. */
        gross: sum(all.pay, all.incomeTax, all.employeeInsurance), total: sum(all.pay, all.incomeTax, all.employeeInsurance, all.companyInsurance),
        canRemove: parts.every((p) => p.answer.canRemove),
      }];
    });
  }
}
export const salaryService = new SalaryService();
