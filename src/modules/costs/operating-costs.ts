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
  /** `YYYY-MM` for a fixed charge (the month it belongs to), `YYYY-MM-DD` for a one-off. */
  when: string;
  /** In the store currency, or null when it could not be converted. */
  amount: number | null;
  unavailableReason?: string;
  /** Set when the amount was converted from another currency. */
  fx?: { from: string; rate: string; rateDate: string; quality: string };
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

export function spreadCharges(charges: Charge[], from: string, to: string, currency: string) {
  const digits = minorDigits(currency);
  const unit = 10 ** digits;
  const minor = (value: number) => Math.round(value * unit);

  const dates: string[] = [];
  for (let d = from; d <= to; d = addDateDays(d, 1)) dates.push(d);
  const days = new Map<string, { fixed: number; oneOff: number }>(dates.map((d) => [d, { fixed: 0, oneOff: 0 }]));
  const unavailable: Array<{ kind: ChargeKind; id: string; name: string; when: string; reason: string }> = [];
  const byItem = new Map<string, { kind: ChargeKind; id: string; name: string; category: string; amount: number }>();

  for (const charge of charges) {
    if (charge.amount === null) {
      unavailable.push({ kind: charge.kind, id: charge.id, name: charge.name, when: charge.when, reason: charge.unavailableReason ?? 'UNAVAILABLE' });
      continue;
    }
    let inRangeMinor = 0;
    if (charge.kind === 'ONE_OFF') {
      const day = days.get(charge.when);
      if (day) {
        day.oneOff += minor(charge.amount);
        inRangeMinor = minor(charge.amount);
      }
    } else {
      const n = daysInMonth(charge.when);
      const parts = allocateEvenly(minor(charge.amount), n);
      parts.forEach((part, i) => {
        const date = `${charge.when}-${String(i + 1).padStart(2, '0')}`;
        const day = days.get(date);
        if (day) {
          day.fixed += part;
          inRangeMinor += part;
        }
      });
    }
    if (inRangeMinor !== 0 || charge.kind === 'FIXED') {
      const key = `${charge.kind}:${charge.id}`;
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
