/**
 * Closing a month of the profit and loss (AHM-330, docs/MONTH_CLOSING.md). Pure: no database, no clock. A closed month is the
 * statement as it was; nothing here works a figure out, it only says what is missing and what is different now.
 */
import { createHash } from 'node:crypto';

import type { ValueState } from './money-statement.js';
import type { RevenueBasis } from './revenue-basis.js';
import type { PnlFigure, PnlSection } from './profit-and-loss.js';

export const MONTH_CLOSING_FLAG = 'month-closing';

/** The rules a statement was worked out with. Figures of different rules are shown, and never compared. */
export interface PnlVersions {
  contract: number;
  orderDiscountNet: boolean;
  salesWithoutTax: boolean;
  adSpendFreshness: boolean;
  expenses: boolean;
  /** Sales counted on delivery, with the courier's fees. A month closed before that existed does not have it. */
  courierProfit?: boolean;
}

/** Orders without a final outcome from the courier. `netRevenue` leaves out the ones whose revenue is not known. */
export interface PendingOrders {
  orders: number;
  netRevenue: number;
  unknownOrders: number;
}

/** What is stored when a month is closed. */
export interface ClosedFigures {
  lines: PnlFigure[];
  orders: { counted: number; cancelled: number; otherCurrency: number };
  /** `pending`: orders placed in the month that were still on their way. Not on a month closed before it existed. */
  revenue: { basis: RevenueBasis; assumed: boolean; note: string; pending?: PendingOrders | null };
  versions: PnlVersions;
  dataQuality: unknown[];
}

export interface ClosingItem {
  code: string;
  count: number | null;
  fixPath: string | null;
  amount?: number;
  date?: string;
  /** The figures are not whole because of it: the merchant has to say they close the month anyway. The rest is only to know. */
  needsAccept: boolean;
}

export const sameRules = (a: PnlVersions, b: PnlVersions) =>
  a.orderDiscountNet === b.orderDiscountNet && a.salesWithoutTax === b.salesWithoutTax && a.adSpendFreshness === b.adSpendFreshness && a.expenses === b.expenses && (a.courierProfit ?? false) === (b.courierProfit ?? false);

/** What to look at before a month is closed: what is missing in its net profit, and what may still move. */
export function closingChecklist(input: { month: string; to: string; lines: PnlFigure[]; shopifyReadThrough: string | null; pending?: PendingOrders | null }): ClosingItem[] {
  const { month, to, lines } = input;
  const net = lines.find((line) => line.key === 'netProfit');
  const items: ClosingItem[] = (net?.missing ?? []).map((item) => ({ code: item.code, count: item.count, fixPath: item.fixPath, needsAccept: true }));
  // Orders of the last days may not have reached Metrico: the figures then look whole and are not.
  if (input.shopifyReadThrough === null || input.shopifyReadThrough <= to)
    items.push({ code: 'SHOPIFY_NOT_READ', count: null, fixPath: '/app/integrations#shopify-integration', ...(input.shopifyReadThrough ? { date: input.shopifyReadThrough } : {}), needsAccept: true });
  // They are counted in the month they arrive in, so nothing is missing here.
  if (input.pending && input.pending.orders > 0) items.push({ code: 'PENDING_DELIVERY', count: input.pending.orders, fixPath: null, ...(input.pending.unknownOrders === 0 ? { amount: input.pending.netRevenue } : {}), needsAccept: false });
  const seen = new Set<string>();
  for (const line of lines)
    for (const note of line.kind === 'LINE' ? line.notes : []) {
      const key = `${line.key} ${note.code}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ code: note.code, count: note.count ?? null, fixPath: note.code.startsWith('RETURNS_') ? `/app/finance?tab=returns&month=${month}` : null, ...(note.amount !== undefined ? { amount: note.amount } : {}), ...(note.date ? { date: note.date } : {}), needsAccept: note.code === 'ADS_KNOWN_UP_TO' });
    }
  if (!lines.some((line) => line.section === 'EXPENSES' && line.kind === 'LINE')) items.push({ code: 'NO_EXPENSES', count: null, fixPath: `/app/finance?tab=entries&month=${month}`, needsAccept: false });
  return items;
}

/** Amounts are compared in the smallest unit of the currency, so a difference nobody can see is none. */
const minor = (amount: number | null, unit: number) => (amount === null ? null : Math.round(amount * unit) || 0);

/** Stands for the figures and the checklist a merchant looked at. When it is another one at the moment of closing, they saw something else. */
export function closingFingerprint(input: { currency: string; figures: ClosedFigures; items: ClosingItem[]; unit: number }): string {
  const { figures, items, unit } = input;
  const seen = [input.currency, figures.versions, figures.orders, figures.lines.map((l) => [l.key, minor(l.amount, unit), l.state]), items.map((i) => [i.code, i.fixPath, i.count, i.amount ?? null, i.date ?? null])];
  return createHash('sha256').update(JSON.stringify(seen)).digest('hex').slice(0, 32);
}

export interface ClosingChange {
  key: string;
  label: string;
  section: PnlSection;
  kind: PnlFigure['kind'];
  sign: PnlFigure['sign'];
  closed: number | null;
  closedState: ValueState;
  now: number | null;
  nowState: ValueState;
  /** `now - closed`. Null when one of them is Unknown. */
  difference: number | null;
}

/** The lines that would be different if the month were worked out now. A line only one of them has was 0 in the other. */
export function closingChanges(closed: PnlFigure[], now: PnlFigure[], unit: number): ClosingChange[] {
  const before = new Map(closed.map((line) => [line.key, line]));
  const after = new Map(now.map((line) => [line.key, line]));
  // In the order of the statement: a line that is gone stands where it stood, before the total of its section.
  const order = [...now];
  for (const line of closed) {
    if (after.has(line.key)) continue;
    const at = order.findIndex((l) => l.section === line.section && l.kind === 'TOTAL');
    order.splice(at === -1 ? order.length : at, 0, line);
  }
  return order.flatMap((line) => {
    const was = before.get(line.key);
    const is = after.get(line.key);
    const [a, b] = [was ? was.amount : 0, is ? is.amount : 0];
    if (minor(a, unit) === minor(b, unit)) return [];
    return [{
      key: line.key, label: line.label, section: line.section, kind: line.kind, sign: line.sign,
      closed: a, closedState: was?.state ?? 'KNOWN', now: b, nowState: is?.state ?? 'KNOWN',
      difference: a === null || b === null ? null : (minor(b, unit)! - minor(a, unit)!) / unit,
    }];
  });
}
