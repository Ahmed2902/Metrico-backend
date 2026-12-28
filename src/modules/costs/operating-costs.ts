/**
 * Fixed monthly costs and one-off expenses spread over days (AHM-182, 04.4). Pure: no database, no clock, no FX.
 *
 * - A monthly cost is spread evenly over the days of that month (store-local calendar). The split is done in whole minor
 *   units (cents) so a month's days add up to the monthly amount exactly: the leftover cents go to the first days.
 * - A one-off lands on its date.
 * - Amounts arrive already in the store currency (or marked unavailable when an FX rate was missing). An unavailable
 *   charge is listed and never added as zero.
 */
import { addDateDays } from '../../lib/store-dates.js';

export type ChargeKind = 'FIXED' | 'ONE_OFF';

export interface Charge {
  kind: ChargeKind;
  /** The fixed cost's `costKey` or the one-off's id. */
  id: string;
  name: string;
  category: string;
  /** Only on a cost from before expenses. */
  notes?: string | null;
  /** `YYYY-MM` for a fixed charge (the month it belongs to), `YYYY-MM-DD` for a one-off and for a payment of an expense. */
  when: string;
  /** In the store currency, or null when it could not be converted. */
  amount: number | null;
  unavailableReason?: string;
  /** Set when the amount was converted from another currency. */
  fx?: { from: string; rate: string; rateDate: string; quality: string };
  /** Only for a payment of an expense (AHM-324): the days it covers and what each one carries, in minor units. */
  covers?: { from: string; to: string };
  days?: ReadonlyArray<{ date: string; minor: number }>;
  group?: { id: string; name: string } | null;
  department?: { id: string; name: string } | null;
}

export function minorDigits(currency: string): number {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

export function daysInMonth(month: string): number {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Splits a total in minor units over `days` days; the sum is exactly the total. The first days carry the extra units. */
export function allocateEvenly(totalMinor: number, days: number): number[] {
  const base = Math.trunc(totalMinor / days);
  const extra = totalMinor - base * days;
  const step = extra < 0 ? -1 : 1;
  return Array.from({ length: days }, (_, i) => base + (i < Math.abs(extra) ? step : 0));
}

export const monthOf = (date: string) => date.slice(0, 7);
export const addMonths = (month: string, n: number): string => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

/** Every month from the month of `from` to the month of `to`, inclusive. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = monthOf(from); m <= monthOf(to); m = addMonths(m, 1)) out.push(m);
  return out;
}

export interface FixedLike {
  startMonth: string;
  endMonth: string | null;
}
export const fixedActiveInMonth = (row: FixedLike, month: string) => row.startMonth <= month && (row.endMonth === null || month <= row.endMonth);

export interface DayAmount {
  date: string;
  fixed: number;
  oneOff: number;
  total: number;
}

/** What each day carries of one charge that is known, in minor units. */
function dayParts(charge: Charge & { amount: number }, minor: (value: number) => number): ReadonlyArray<{ date: string; minor: number }> {
  if (charge.days) return charge.days;
  if (charge.kind === 'ONE_OFF') return [{ date: charge.when, minor: minor(charge.amount) }];
  return allocateEvenly(minor(charge.amount), daysInMonth(charge.when)).map((part, i) => ({ date: `${charge.when}-${String(i + 1).padStart(2, '0')}`, minor: part }));
}

export function spreadCharges(charges: Charge[], from: string, to: string, currency: string) {
  const digits = minorDigits(currency);
  const unit = 10 ** digits;
  const minor = (value: number) => Math.round(value * unit);

  const dates: string[] = [];
  for (let d = from; d <= to; d = addDateDays(d, 1)) dates.push(d);
  const days = new Map<string, { fixed: number; oneOff: number }>(dates.map((d) => [d, { fixed: 0, oneOff: 0 }]));
  const unavailable: Array<{ kind: ChargeKind; id: string; name: string; when: string; reason: string; covers?: { from: string; to: string } }> = [];
  const byItem = new Map<string, { kind: ChargeKind; id: string; name: string; category: string; amount: number }>();

  for (const charge of charges) {
    if (charge.amount === null) {
      unavailable.push({ kind: charge.kind, id: charge.id, name: charge.name, when: charge.when, reason: charge.unavailableReason ?? 'UNAVAILABLE', ...(charge.covers ? { covers: charge.covers } : {}) });
      continue;
    }
    let inRangeMinor = 0;
    for (const part of dayParts({ ...charge, amount: charge.amount }, minor)) {
      const day = days.get(part.date);
      if (!day) continue;
      day[charge.kind === 'ONE_OFF' ? 'oneOff' : 'fixed'] += part.minor;
      inRangeMinor += part.minor;
    }
    if (inRangeMinor !== 0 || charge.kind === 'FIXED') {
      const key = `${charge.kind}:${charge.id}:${charge.category}`;
      const entry = byItem.get(key) ?? { kind: charge.kind, id: charge.id, name: charge.name, category: charge.category, amount: 0 };
      entry.amount += inRangeMinor;
      byItem.set(key, entry);
    }
  }

  const out: DayAmount[] = dates.map((date) => {
    const d = days.get(date)!;
    return { date, fixed: d.fixed / unit, oneOff: d.oneOff / unit, total: (d.fixed + d.oneOff) / unit };
  });
  const fixed = [...days.values()].reduce((s, d) => s + d.fixed, 0);
  const oneOff = [...days.values()].reduce((s, d) => s + d.oneOff, 0);
  return {
    days: out,
    totals: { fixed: fixed / unit, oneOff: oneOff / unit, total: (fixed + oneOff) / unit },
    items: [...byItem.values()].filter((i) => i.amount !== 0).map((i) => ({ ...i, amount: i.amount / unit })),
    unavailable,
    /** False when any charge in scope could not be converted: the totals then understate. */
    complete: unavailable.length === 0,
  };
}

export interface GroupTotal {
  id: string | null;
  name: string | null;
  amount: number | null;
  knownAmount: number;
  notConverted: number;
}

/**
 * The charges of a range per group and per department (AHM-324). Both lists add up exactly to the fixed and one-off totals of
 * the same range. A cost without a group or department, such as every cost from before expenses, has `id` null.
 */
export function chargeGroups(charges: readonly Charge[], from: string, to: string, currency: string): { byGroup: Array<GroupTotal & { category: string }>; byDepartment: GroupTotal[] } {
  const unit = 10 ** minorDigits(currency);
  const groups = new Map<string, { id: string | null; name: string | null; category: string; minor: number; notConverted: number }>();
  const departments = new Map<string, { id: string | null; name: string | null; minor: number; notConverted: number }>();
  for (const charge of charges) {
    const parts = charge.amount === null ? null : dayParts({ ...charge, amount: charge.amount }, (value) => Math.round(value * unit)).filter((p) => p.date >= from && p.date <= to);
    if (parts?.length === 0) continue;
    const group = charge.group ?? null;
    const department = charge.department ?? null;
    const groupKey = `${group?.id ?? ''}:${charge.category}`;
    const groupTotal = groups.get(groupKey) ?? { id: group?.id ?? null, name: group?.name ?? null, category: charge.category, minor: 0, notConverted: 0 };
    const departmentTotal = departments.get(department?.id ?? '') ?? { id: department?.id ?? null, name: department?.name ?? null, minor: 0, notConverted: 0 };
    for (const total of [groupTotal, departmentTotal]) {
      if (parts === null) total.notConverted += 1;
      else total.minor += parts.reduce((s, p) => s + p.minor, 0);
    }
    groups.set(groupKey, groupTotal);
    departments.set(department?.id ?? '', departmentTotal);
  }
  const amounts = ({ minor, notConverted }: { minor: number; notConverted: number }) => ({ amount: notConverted > 0 ? null : minor / unit, knownAmount: minor / unit, notConverted });
  const order = (a: GroupTotal, b: GroupTotal) => b.knownAmount - a.knownAmount || (a.name ?? '').localeCompare(b.name ?? '');
  return {
    byGroup: [...groups.values()].map((g) => ({ id: g.id, name: g.name, category: g.category, ...amounts(g) })).sort(order),
    byDepartment: [...departments.values()].map((d) => ({ id: d.id, name: d.name, ...amounts(d) })).sort(order),
  };
}
