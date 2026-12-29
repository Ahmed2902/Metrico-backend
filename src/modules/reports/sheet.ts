/**
 * A sheet: the stored shape of the newer report sections (ads, stock, products, customers, costs of a month, who owes what).
 * Every one is drawn, mailed and printed by the same code, so a new report needs no new screen. Pure.
 *
 * `null` is Unknown, never 0. A text cell is shown as it is, also in a column of numbers ("-" is "does not apply").
 */
export type SheetUnit = 'MONEY' | 'COUNT' | 'PERCENT' | 'RATIO';
export type SheetCell = number | string | null;
export interface SheetFigure {
  key: string;
  label: string;
  unit: SheetUnit;
  value: number | null;
  /** The value is only the part that is known. */
  atLeast: boolean;
  /** Against the period before, in percent. Null when it cannot be compared. A share (PERCENT) is never compared: a percent of a percent misleads. */
  changePct: number | null;
  goodWhen: 'UP' | 'DOWN' | 'NONE';
}
export interface SheetTable {
  key: string;
  title: string;
  /** Said when there is no row. */
  empty: string;
  columns: Array<{ label: string; unit: SheetUnit | 'DATE' | 'TEXT' }>;
  /** `lowSample`: made of so few customers that a public link leaves the row out (`report-links/public-view.ts`). */
  rows: Array<{ label: string; detail: string | null; values: SheetCell[]; lowSample?: true }>;
  /** Rows that were left out. */
  more: number;
}
export interface Sheet {
  sheet: 1;
  title: string;
  currency: string | null;
  /** The day the figures were read, for figures of a moment and not of the period. */
  asOf: string | null;
  comparison: { from: string; to: string; complete: boolean; note: string | null } | null;
  figures: SheetFigure[];
  tables: SheetTable[];
  notes: string[];
}

/** The sections that are sheets. A Viewer gets none of them: they are about money. */
export const SHEET_SECTIONS = ['adsReport', 'stockReport', 'productReport', 'customerReport', 'monthCosts', 'owedMoney'] as const;

const MAX_ROWS = 25;
export const table = (key: string, title: string, empty: string, columns: SheetTable['columns'], rows: SheetTable['rows'], total = rows.length): SheetTable => ({
  key, title, empty, columns, rows: rows.slice(0, MAX_ROWS), more: Math.max(0, total - Math.min(rows.length, MAX_ROWS)),
});

const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;
/** A figure with its change. `known` is the part that is known of a value that is not: it is said as "at least". */
export function figure(key: string, label: string, unit: SheetUnit, value: number | null, options: { previous?: number | null; known?: number; goodWhen?: SheetFigure['goodWhen'] } = {}): SheetFigure {
  const { previous = null, known = 0, goodWhen = 'NONE' } = options;
  const atLeast = value === null && known > 0;
  const shown = value ?? (atLeast ? known : null);
  const changePct = value === null || previous === null ? null : previous === 0 ? (value === 0 ? 0 : null) : round(((value - previous) / Math.abs(previous)) * 100, 1);
  return { key, label, unit, value: shown === null ? null : round(shown), atLeast, changePct, goodWhen };
}

export const isSheet = (value: unknown): value is Sheet => typeof value === 'object' && value !== null && (value as { sheet?: unknown }).sheet === 1;
