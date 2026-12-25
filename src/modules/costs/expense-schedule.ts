/**
 * When an expense is paid and which days each payment covers (AHM-324, docs/EXPENSES.md). Pure: no database, no clock, no FX.
 *
 * The unit is one payment, and it covers one period. A payment is known by its `periodStart`, which stays the same when the
 * payment day changes. Profit spreads a payment over the days it covers; cash takes it whole on its day. Dates are store-local.
 */
import { addDateDays } from '../../lib/store-dates.js';
import { addMonths, allocateEvenly, daysInMonth, monthOf } from './operating-costs.js';

export const REPEATS = ['ONCE', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY'] as const;
export type Repeat = (typeof REPEATS)[number];
export type CoversMonth = 'SAME' | 'BEFORE';
export type PaymentStatus = 'LATE' | 'DUE_SOON' | 'UPCOMING' | 'PAID' | 'SKIPPED';

/** What is paid from one period on, until the next version. */
export interface PlanVersion {
  version: number;
  /** The date the merchant gave for the change. */
  fromDate: string;
  /** The first period it applies to. */
  fromPeriodStart: string;
  amount: number;
  currencyCode: string;
  payDay: number | null;
  /** The day of its first payment, when the payment day falls before the change: that one payment keeps the day it had. */
  firstDate?: string | null;
  groupId: string | null;
  departmentId: string | null;
}
/** What is stored about one payment. */
export interface StoredPayment {
  periodStart: string;
  plannedAmount: number | null;
  skipped: boolean;
  paidDate: string | null;
  paidAmount: number | null;
}
export interface ExpensePlan {
  repeat: Repeat;
  coversMonth: CoversMonth;
  startDate: string;
  endDate: string | null;
  /** Payments from this day on are marked by hand. Null: every payment is taken as paid on its day. */
  trackPaymentsFrom: string | null;
  /** In the order of `fromPeriodStart`. The first one starts the periods. */
  versions: readonly PlanVersion[];
  payments: readonly StoredPayment[];
}
export interface PlannedPayment {
  periodStart: string;
  date: string;
  covers: { from: string; to: string };
  version: PlanVersion;
  /** The amount for this one payment when it has its own, otherwise the version's. */
  planned: number;
  stored: StoredPayment | null;
}
export type PlanInput = Pick<ExpensePlan, 'repeat' | 'coversMonth' | 'startDate' | 'endDate'> & Pick<PlanVersion, 'amount' | 'currencyCode' | 'payDay' | 'groupId' | 'departmentId'>;

const MONTHS: Record<Repeat, number> = { ONCE: 0, WEEKLY: 0, BIWEEKLY: 0, MONTHLY: 1, QUARTERLY: 3, YEARLY: 12 };
const DAYS: Record<Repeat, number> = { ONCE: 1, WEEKLY: 7, BIWEEKLY: 14, MONTHLY: 0, QUARTERLY: 0, YEARLY: 0 };
/** Repeats that have a payment day of the month. */
export const hasPayDay = (repeat: Repeat) => MONTHS[repeat] > 0;
/** The payment is made in the period's own month, or in the one after it. */
const payMonthOffset = (plan: Pick<ExpensePlan, 'coversMonth'>) => (plan.coversMonth === 'BEFORE' ? 1 : 0);

export const dayOfMonth = (month: string, day: number) => `${month}-${String(Math.min(day, daysInMonth(month))).padStart(2, '0')}`;
export const firstOfMonth = (date: string) => `${monthOf(date)}-01`;
const later = (a: string, b: string) => (a > b ? a : b);

/** The period of the first payment: the first payment day on or after the start. */
function firstPeriodStart(input: Pick<PlanInput, 'repeat' | 'coversMonth' | 'startDate' | 'payDay'>): string {
  if (!hasPayDay(input.repeat)) return input.startDate;
  const month = monthOf(input.startDate);
  const payMonth = dayOfMonth(month, input.payDay!) >= input.startDate ? month : addMonths(month, 1);
  return `${addMonths(payMonth, -payMonthOffset(input))}-01`;
}

export const firstVersion = (input: PlanInput): PlanVersion => ({
  version: 1,
  fromDate: input.startDate,
  fromPeriodStart: firstPeriodStart(input),
  amount: input.amount,
  currencyCode: input.currencyCode,
  payDay: input.payDay,
  groupId: input.groupId,
  departmentId: input.departmentId,
});

/** The payment day of a version in the month a period is paid in. */
const plannedDay = (plan: ExpensePlan, periodStart: string, payDay: number) => later(dayOfMonth(addMonths(monthOf(periodStart), payMonthOffset(plan)), payDay), plan.startDate);

/** The day of the payment for one period, under its version. */
function paymentDate(plan: ExpensePlan, periodStart: string, version: PlanVersion): string {
  if (!hasPayDay(plan.repeat)) return periodStart;
  return (version.fromPeriodStart === periodStart && version.firstDate) || plannedDay(plan, periodStart, version.payDay!);
}

function covered(plan: ExpensePlan, periodStart: string): { from: string; to: string } {
  const months = MONTHS[plan.repeat];
  if (months === 0) return { from: periodStart, to: addDateDays(periodStart, DAYS[plan.repeat] - 1) };
  const to = addDateDays(`${addMonths(monthOf(periodStart), months)}-01`, -1);
  return { from: plan.coversMonth === 'BEFORE' ? periodStart : later(periodStart, plan.startDate), to };
}

/**
 * A period to start at so that no payment made on or after a day, or covering one, is missed. Some may come before that day.
 * The work of a read then depends on the days it asks for, not on how long ago the expense started.
 */
function periodNear(plan: ExpensePlan, from: string): string {
  const first = plan.versions[0]!.fromPeriodStart;
  if (plan.repeat === 'ONCE' || from <= first) return first;
  const months = MONTHS[plan.repeat];
  if (months === 0) {
    const periods = Math.floor((Date.parse(from) - Date.parse(first)) / 86_400_000 / DAYS[plan.repeat]);
    return addDateDays(first, Math.max(0, periods - 1) * DAYS[plan.repeat]);
  }
  const index = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
  return `${addMonths(monthOf(first), Math.max(0, Math.floor((index(from) - index(first)) / months) - 2) * months)}-01`;
}

/** Every payment in order, from about a day on. It does not stop by itself without an end date: the reader stops it. */
export function* paymentsOf(plan: ExpensePlan, from = ''): Generator<PlannedPayment> {
  const stored = new Map(plan.payments.map((p) => [p.periodStart, p]));
  let index = 0;
  for (let periodStart = periodNear(plan, from); ; periodStart = hasPayDay(plan.repeat) ? `${addMonths(monthOf(periodStart), MONTHS[plan.repeat])}-01` : addDateDays(periodStart, DAYS[plan.repeat])) {
    while (index + 1 < plan.versions.length && plan.versions[index + 1]!.fromPeriodStart <= periodStart) index += 1;
    const version = plan.versions[index]!;
    const date = paymentDate(plan, periodStart, version);
    if (plan.endDate !== null && date > plan.endDate) return;
    const own = stored.get(periodStart) ?? null;
    yield { periodStart, date, covers: covered(plan, periodStart), version, planned: own?.plannedAmount ?? version.amount, stored: own };
    if (plan.repeat === 'ONCE') return;
  }
}

/** The payments that are due, or whose days have begun, up to a date. With `from` a few before that day can still be in it. */
export function paymentsUntil(plan: ExpensePlan, until: string, from = ''): PlannedPayment[] {
  const out: PlannedPayment[] = [];
  for (const payment of paymentsOf(plan, from)) {
    if (payment.date > until && payment.covers.from > until) break;
    out.push(payment);
  }
  return out;
}

export function findPayment(plan: ExpensePlan, periodStart: string): PlannedPayment | null {
  for (const payment of paymentsOf(plan, periodStart)) if (payment.periodStart >= periodStart) return payment.periodStart === periodStart ? payment : null;
  return null;
}

/**
 * One payment in whole minor units over the days it covers. A quarter and a year first give every month an equal share, then
 * each month's share goes over its days. The first months and the first days carry the leftover units. Skipped: no days.
 */
export function dailyShares(plan: Pick<ExpensePlan, 'repeat'>, payment: PlannedPayment, totalMinor: number): Array<{ date: string; minor: number }> {
  if (payment.stored?.skipped) return [];
  const { from, to } = payment.covers;
  const spread = (first: string, last: string, minor: number) => {
    const days = Math.round((Date.parse(last) - Date.parse(first)) / 86_400_000) + 1;
    return allocateEvenly(minor, days).map((part, i) => ({ date: addDateDays(first, i), minor: part }));
  };
  const months = MONTHS[plan.repeat];
  if (months <= 1) return spread(from, to, totalMinor);
  return allocateEvenly(totalMinor, months).flatMap((share, i) => {
    const month = addMonths(monthOf(payment.periodStart), i);
    return spread(later(`${month}-01`, from), `${month}-${daysInMonth(month)}`, share);
  });
}

/** Paid by hand, taken as paid on its day, late, due within 7 days, or later. */
export function paymentStatus(plan: Pick<ExpensePlan, 'trackPaymentsFrom'>, payment: PlannedPayment, today: string): { status: PaymentStatus; paidAssumed: boolean } {
  const { stored, date } = payment;
  if (stored?.skipped) return { status: 'SKIPPED', paidAssumed: false };
  if (stored?.paidDate) return { status: 'PAID', paidAssumed: false };
  if (date <= today && (plan.trackPaymentsFrom === null || date < plan.trackPaymentsFrom)) return { status: 'PAID', paidAssumed: true };
  return { status: date < today ? 'LATE' : date <= addDateDays(today, 7) ? 'DUE_SOON' : 'UPCOMING', paidAssumed: false };
}

/** The last payment of an expense that ends, and the last month it covers. Null without an end, or when nothing is paid. */
export function lastPayment(plan: ExpensePlan): { date: string; lastCoveredMonth: string | null } | null {
  if (plan.endDate === null || plan.repeat === 'ONCE') return null;
  let last: PlannedPayment | null = null;
  for (const payment of paymentsOf(plan, plan.endDate)) if (!payment.stored?.skipped) last = payment;
  // The last ones can all be skipped.
  if (last === null) for (const payment of paymentsOf(plan)) if (!payment.stored?.skipped) last = payment;
  return last && { date: last.date, lastCoveredMonth: hasPayDay(plan.repeat) ? monthOf(last.covers.to) : null };
}

/**
 * The earliest end that drops no payment with days before the current month, and none that was marked paid. Dropping one of
 * those would change a month already over, or money that really left.
 */
export function earliestEndDate(plan: ExpensePlan, today: string): string {
  const thisMonth = firstOfMonth(today);
  const lastPaid = plan.payments.filter((p) => p.paidDate !== null).map((p) => p.periodStart).sort().at(-1) ?? '';
  let earliest = plan.startDate;
  for (const payment of paymentsOf(plan)) {
    if (payment.covers.from >= thisMonth && payment.periodStart > lastPaid) break;
    if (payment.covers.from < thisMonth || payment.periodStart <= lastPaid) earliest = later(earliest, payment.date);
  }
  return earliest;
}

/** Whether an expense may end on a day. A later end than the one it has must not add a payment with days before this month. */
export function endAllowed(plan: ExpensePlan, endDate: string, today: string): boolean {
  if (plan.repeat === 'ONCE' || endDate < earliestEndDate(plan, today)) return false;
  if (plan.endDate === null || endDate <= plan.endDate) return true;
  const thisMonth = firstOfMonth(today);
  return !paymentsUntil({ ...plan, endDate }, today).some((p) => p.date > plan.endDate! && p.covers.from < thisMonth);
}

export type PlanChange = { fromDate: string } & { [K in 'amount' | 'currencyCode' | 'payDay' | 'groupId' | 'departmentId']?: PlanVersion[K] | undefined };
export type ChangeError = 'EXPENSE_CHANGE_IN_PAST' | 'EXPENSE_NO_PAYMENT_LEFT' | 'EXPENSE_PAYMENT_PAID' | 'EXPENSE_PAYMENT_CHANGED' | 'EXPENSE_CHANGE_AFTER_END';

/** The payment a change starts with: the first on or after its date, or with `BEFORE` the one that covers the month of that date. */
function changedPayment(plan: ExpensePlan, fromDate: string): PlannedPayment | null {
  for (const payment of paymentsOf(plan)) if (plan.coversMonth === 'BEFORE' ? payment.periodStart >= firstOfMonth(fromDate) : payment.date >= fromDate) return payment;
  return null;
}

/**
 * The day a version's own first payment keeps, or null when it follows the payment day. A new payment day never moves that one
 * payment before the change, nor a payment still ahead to a day already over: it would count as paid without being paid.
 */
function keptDay(plan: ExpensePlan, version: PlanVersion, had: string, today: string): string | null {
  if (plan.coversMonth === 'BEFORE' || version.payDay === null) return null;
  const earliest = had >= today ? later(version.fromDate, today) : version.fromDate;
  return plannedDay(plan, version.fromPeriodStart, version.payDay) < earliest ? had : null;
}

/**
 * The versions after a change. It applies from its first payment on, to that whole payment. There is one version per period: a
 * second change of the same payment takes the place of the first. A change that was already planned for later keeps what it set
 * itself, where an amount and its currency belong together, and still starts with the first payment on or after its own date.
 */
export function applyChange(plan: ExpensePlan, change: PlanChange, today: string): { versions: PlanVersion[]; fromPeriodStart: string } | { error: ChangeError } {
  if (change.fromDate < firstOfMonth(today)) return { error: 'EXPENSE_CHANGE_IN_PAST' };
  const target = changedPayment(plan, change.fromDate);
  if (target === null) return { error: 'EXPENSE_NO_PAYMENT_LEFT' };
  const { periodStart } = target;
  const affected = plan.payments.filter((p) => p.periodStart >= periodStart);
  if (affected.some((p) => p.paidDate !== null)) return { error: 'EXPENSE_PAYMENT_PAID' };

  const newDay = change.payDay !== undefined && change.payDay !== target.version.payDay;
  const own = plan.versions.findIndex((v) => v.fromPeriodStart === periodStart);
  // A new day before a planned change of the same payment: that change stays, and may now start with a later payment.
  const stays = newDay && plan.coversMonth === 'SAME' && own > 0 && plan.versions[own]!.fromDate > change.fromDate;
  const base = stays ? plan.versions[own - 1]! : target.version;
  const replaces = own >= 0 && !stays;
  const next: PlanVersion = {
    ...base,
    version: replaces ? base.version : Math.max(...plan.versions.map((v) => v.version)) + 1,
    fromPeriodStart: periodStart,
    fromDate: replaces && !newDay ? later(base.fromDate, change.fromDate) : change.fromDate,
    firstDate: replaces ? (base.firstDate ?? null) : null,
    amount: change.amount ?? base.amount,
    currencyCode: change.currencyCode ?? base.currencyCode,
    payDay: change.payDay ?? base.payDay,
    groupId: change.groupId === undefined ? base.groupId : change.groupId,
    departmentId: change.departmentId === undefined ? base.departmentId : change.departmentId,
  };
  if (newDay) next.firstDate = keptDay(plan, next, target.date, today);

  // A later change keeps what it set itself, seen against the version it came after. The rest follows what now comes before it.
  const versions = [...plan.versions.filter((v) => v.fromPeriodStart < periodStart), next];
  let cameAfter = base;
  for (const planned of plan.versions.filter((v) => v.fromPeriodStart > periodStart || (stays && v.fromPeriodStart === periodStart))) {
    const before = versions.at(-1)!;
    const version = { ...planned };
    if (planned.amount === cameAfter.amount && planned.currencyCode === cameAfter.currencyCode) Object.assign(version, { amount: before.amount, currencyCode: before.currencyCode });
    if (planned.payDay === cameAfter.payDay) version.payDay = before.payDay;
    if (planned.groupId === cameAfter.groupId) version.groupId = before.groupId;
    if (planned.departmentId === cameAfter.departmentId) version.departmentId = before.departmentId;
    if (newDay && plan.coversMonth === 'SAME') {
      const starts = changedPayment({ ...plan, endDate: null, versions }, version.fromDate)!;
      version.fromPeriodStart = starts.periodStart;
      if (before.fromPeriodStart === version.fromPeriodStart) {
        versions.pop();
        // It lands on the payment this change starts with: what was entered now wins, as for any second change of one payment.
        if (before.fromPeriodStart === periodStart) {
          if (change.amount !== undefined || change.currencyCode !== undefined) Object.assign(version, { amount: next.amount, currencyCode: next.currencyCode });
          if (change.payDay !== undefined) version.payDay = next.payDay;
          if (change.groupId !== undefined) version.groupId = next.groupId;
          if (change.departmentId !== undefined) version.departmentId = next.departmentId;
        }
      }
      version.firstDate = keptDay(plan, version, starts.date, today);
    }
    versions.push(version);
    cameAfter = planned;
  }

  const after: ExpensePlan = { ...plan, versions };
  // An end stays where it is. A payment day after it would take away a payment that was there.
  const count = (p: ExpensePlan) => (plan.endDate === null ? 0 : paymentsUntil(p, plan.endDate).length);
  if (newDay && count(after) < count(plan)) return { error: 'EXPENSE_CHANGE_AFTER_END' };
  // An amount set for one payment is in the currency it had.
  if (affected.some((p) => p.plannedAmount !== null && findPayment(plan, p.periodStart)?.version.currencyCode !== findPayment(after, p.periodStart)?.version.currencyCode)) return { error: 'EXPENSE_PAYMENT_CHANGED' };
  return { versions, fromPeriodStart: periodStart };
}
