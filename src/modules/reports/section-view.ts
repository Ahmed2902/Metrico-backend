/**
 * The words of the plain report sections, for the email and the PDF. Pure: one stored section goes in, labelled lines come out.
 * Nothing is worked out here except a share written as a percent. A section with another shape (an old snapshot) gives null.
 */
import { isSheet, type Sheet, type SheetCell, type SheetTable } from './sheet.js';

type Raw = Record<string, unknown>;
const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const records = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter(isRecord) : []);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** "$1,234", or cents below a thousand. A missing amount is Unknown. */
export function reportMoney(value: unknown, currency: unknown): string {
  const amount = num(value);
  if (amount === null) return 'Unknown';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: typeof currency === 'string' ? currency : 'USD', maximumFractionDigits: Math.abs(amount) >= 1000 ? 0 : 2 }).format(amount);
  } catch {
    return String(amount);
  }
}
const count = (v: unknown) => num(v)?.toLocaleString('en-US') ?? 'Unknown';
const orders = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'order' : 'orders'}`;
const percent = (n: number) => `${(Math.round(n * 1000) / 10).toLocaleString('en-US')}%`;
const changeText = (v: unknown) => {
  const change = num(v);
  return change === null ? null : `${change > 0 ? '+' : ''}${Math.round(change * 10) / 10}%`;
};

export interface SectionRow {
  label: string;
  value: string;
  /** Against the period before, as "+3.2%". Null when nothing is compared. */
  change?: string | null;
  goodWhen?: string;
  changePct?: number | null;
  total?: boolean;
}
export interface SectionTable {
  title: string;
  columns: string[];
  rows: Array<{ label: string; cells: string[]; detail?: string | null }>;
  /** Rows the stored list leaves out already. */
  more?: number;
  /** Said when there is no row. */
  empty?: string;
  /** Short enough to stand in the email too. */
  inEmail?: boolean;
}
export interface SectionView {
  title: string;
  rows: SectionRow[];
  notes: string[];
  /** Longer lists. The PDF prints them; the email leaves them to the full report. */
  tables: SectionTable[];
}

/** The profit statement of the period: the same lines as the review's "What you kept". */
function moneyView(section: Raw): SectionView | null {
  if (!Array.isArray(section.lines) || !isRecord(section.netProfit)) return null;
  const lines = [...records(section.lines), section.netProfit];
  const compared = !isRecord(section.comparison) || section.comparison.complete !== false;
  const missing = lines.filter((l) => l.key !== 'netProfit' && num(l.value) === null).map((l) => String(l.label).replace(/^Less /, '').toLowerCase());
  const comparison = isRecord(section.comparison) ? section.comparison : null;
  return {
    title: 'What you kept',
    rows: lines.map((l) => ({
      label: String(l.label), value: reportMoney(l.value, section.currency), change: compared ? (changeText(l.changePct) ?? 'no comparison') : null,
      goodWhen: String(l.goodWhen), changePct: num(l.changePct), total: l.key === 'netProfit',
    })),
    notes: [
      ...(num(section.marginPct) === null ? [] : [`You kept ${num(section.marginPct)!.toLocaleString('en-US')}% of net sales.`]),
      ...(Array.isArray(section.notes) ? section.notes.map(String) : []),
      ...(missing.length > 0 ? [`Net profit needs every line. Still incomplete: ${missing.join(', ')}. Open Money to see what to fill in.`] : []),
      ...(compared && comparison ? [`Changes are against ${comparison.from === comparison.to ? String(comparison.from) : `${String(comparison.from)} to ${String(comparison.to)}`}.`] : []),
      ...(typeof comparison?.note === 'string' ? [comparison.note] : []),
    ],
    tables: [],
  };
}

const ORDER_STATES: Array<[string, string]> = [['DELIVERED', 'Delivered'], ['ASSUMED', 'Counted when placed'], ['PENDING_UNVERIFIED', 'Still on the way'], ['EXCLUDED', 'Cancelled or came back'], ['UNKNOWN', 'Not known']];
/** The orders placed in the period and where they stand. What customers pay for them has shipping and tax in it, so it is not called sales. */
function ordersView(section: Raw): SectionView | null {
  const byState = isRecord(section.revenue) && isRecord(section.revenue.byState) ? section.revenue.byState : null;
  if (!byState || !isRecord(section.orders)) return null;
  const states = ORDER_STATES.flatMap(([key, label]) => {
    const state = byState[key];
    return isRecord(state) && num(state.orders) ? [{ key, label, orders: num(state.orders)!, amount: num(state.amount), unknown: num(state.unknownAmountOrders) ?? 0 }] : [];
  });
  const value = (s: (typeof states)[number]) => (s.unknown > 0 ? 'Unknown' : reportMoney(s.amount, section.currency));
  const onlyPlaced = states.every((s) => s.key === 'ASSUMED');
  return {
    title: 'Orders placed',
    rows: [
      { label: 'Orders', value: count(section.orders.total) },
      ...(onlyPlaced ? states.map((s) => ({ label: 'What customers pay for them', value: value(s) })) : states.map((s) => ({ label: s.label, value: `${value(s)} (${orders(s.orders)})` }))),
    ],
    notes: [
      ...(states.length > 0 ? ['Amounts are what customers pay, shipping and tax included.'] : []),
      ...(num(section.orders.otherCurrency) ? [`${orders(num(section.orders.otherCurrency)!)} in another currency ${section.orders.otherCurrency === 1 ? 'is' : 'are'} not in the amounts.`] : []),
    ],
    tables: [],
  };
}

function fulfilmentView(section: Raw): SectionView | null {
  if (num(section.orders) === null || !('fulfilled' in section)) return null;
  const some = (label: string, v: unknown) => (num(v) ? [{ label, value: count(v) }] : []);
  return {
    title: 'Fulfilment in Shopify',
    rows: [
      { label: 'Orders', value: count(section.orders) }, { label: 'Fulfilled', value: count(section.fulfilled) }, { label: 'Not fulfilled yet', value: count(section.unfulfilled) },
      ...some('Partly fulfilled', section.partiallyFulfilled), ...some('Other', section.other), ...some('Not known', section.unknown), ...some('Cancelled', section.cancelled),
      ...some('Refunded in full', section.refunded), ...some('Refunded in part', section.partiallyRefunded),
    ],
    notes: [],
    tables: [],
  };
}

function rate(metric: unknown): string {
  return isRecord(metric) && metric.state === 'AVAILABLE' && num(metric.value) !== null ? percent(num(metric.value)!) : 'Unknown';
}
function groups(title: string, header: string, rows: unknown): SectionTable[] {
  const list = records(rows);
  if (list.length === 0) return [];
  return [{ title, columns: ['Orders', 'Delivered', 'Came back undelivered'], rows: list.map((g) => ({ label: String(g.label ?? `No ${header}`), cells: [count(g.orders), rate(g.deliveryRate), rate(g.returnToOriginRate)] })) }];
}
function courierView(section: Raw): SectionView | null {
  if (!isRecord(section.deliveryRate)) return null;
  const outcomes = isRecord(section.outcomes) ? section.outcomes : null;
  const days = isRecord(section.averageDeliveryDays) && section.averageDeliveryDays.state === 'AVAILABLE' ? num(section.averageDeliveryDays.value) : null;
  const waiting = outcomes && num(outcomes.orders) !== null && num(outcomes.final) !== null ? num(outcomes.orders)! - num(outcomes.final)! : null;
  const cash = outcomes && isRecord(outcomes.cashAtRisk) ? outcomes.cashAtRisk : null;
  const unknownCash = num(cash?.shipmentsWithoutAmount) ?? 0;
  return {
    title: 'Delivery by the courier',
    rows: [
      ...(outcomes ? [{ label: 'Orders with a final result', value: `${count(outcomes.final)} of ${count(outcomes.orders)}` }] : []),
      { label: 'Delivered and kept', value: `${rate(section.deliveryRate)}${outcomes && num(outcomes.delivered) !== null ? ` (${orders(num(outcomes.delivered)!)})` : ''}` },
      { label: 'Came back undelivered', value: `${rate(section.returnToOriginRate)}${outcomes && num(outcomes.returnedToOrigin) !== null ? ` (${orders(num(outcomes.returnedToOrigin)!)})` : ''}` },
      ...(num(outcomes?.returnedAfterDelivery) ? [{ label: 'Came back after delivery', value: orders(num(outcomes!.returnedAfterDelivery)!) }] : []),
      { label: 'Average delivery time', value: days === null ? 'Unknown' : `${days.toLocaleString('en-US')} days` },
      ...records(cash?.byCurrency).map((c) => ({ label: 'Cash on delivery still on the way', value: `${unknownCash > 0 ? 'At least ' : ''}${reportMoney(c.amount, c.currencyCode)}` })),
    ],
    notes: waiting ? [`${orders(waiting)} ${waiting === 1 ? 'has' : 'have'} no final result yet.`] : [],
    tables: outcomes ? [...groups('By region', 'region', outcomes.byRegion), ...groups('By product', 'product', outcomes.byProduct)] : [],
  };
}

function qualityView(section: Raw): SectionView | null {
  if (!isRecord(section.counts) || !('overallScore' in section)) return null;
  return {
    title: 'Data quality',
    rows: [
      { label: 'Trust score', value: num(section.overallScore) === null ? 'Unknown' : `${count(section.overallScore)} of 100` },
      { label: 'To fix now', value: count(section.counts.critical) }, { label: 'Needs attention', value: count(section.counts.warning) }, { label: 'Good to know', value: count(section.counts.info) },
    ],
    notes: records(section.items).filter((i) => i.severity === 'CRITICAL' || i.severity === 'WARNING').slice(0, 5).map((i) => `${String(i.title)}. ${String(i.message ?? '')}`.trim()),
    tables: [],
  };
}

const cellText = (value: SheetCell, unit: SheetTable['columns'][number]['unit'], currency: string | null): string => {
  if (typeof value === 'string') return value;
  if (value === null) return 'Unknown';
  return unit === 'MONEY' ? reportMoney(value, currency) : unit === 'PERCENT' ? `${value.toLocaleString('en-US', { maximumFractionDigits: 1 })}%` : unit === 'RATIO' ? `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}x` : value.toLocaleString('en-US', { maximumFractionDigits: 1 });
};
function sheetView(sheet: Sheet): SectionView {
  const { comparison, currency } = sheet;
  const compared = comparison !== null && comparison.complete;
  return {
    title: sheet.title,
    rows: sheet.figures.map((f) => ({
      label: f.label, value: `${f.atLeast ? 'At least ' : ''}${cellText(f.value, f.unit, currency)}`, change: compared && f.unit !== 'PERCENT' ? (changeText(f.changePct) ?? 'no comparison') : null, goodWhen: f.goodWhen, changePct: f.changePct,
    })),
    notes: [...sheet.notes, ...(compared ? [`Changes are against ${comparison.from === comparison.to ? comparison.from : `${comparison.from} to ${comparison.to}`}.`] : comparison?.note ? [comparison.note] : [])],
    tables: sheet.tables.map((t) => ({ title: t.title, columns: t.columns.map((c) => c.label), rows: t.rows.map((r) => ({ label: r.label, detail: r.detail, cells: r.values.map((v, i) => cellText(v, t.columns[i]!.unit, currency)) })), more: t.more, empty: t.empty, inEmail: true })),
  };
}

const VIEWS: Record<string, (section: Raw) => SectionView | null> = { money: moneyView, commerce: ordersView, fulfilment: fulfilmentView, courierOutcomes: courierView, dataQuality: qualityView };
export function sectionView(name: string, section: unknown): SectionView | null {
  if (isSheet(section)) return sheetView(section);
  return isRecord(section) && Object.hasOwn(VIEWS, name) ? VIEWS[name]!(section) : null;
}

/** Notes the store keeps for itself: what to do next and what was decided. Someone outside the store never gets them. */
export const INTERNAL_PARTS = ['actions', 'decisions'] as const;
export function withoutInternalParts(content: unknown): unknown {
  if (!isRecord(content) || !isRecord(content.review)) return content;
  return { ...content, review: Object.fromEntries(Object.entries(content.review).filter(([key]) => !(INTERNAL_PARTS as readonly string[]).includes(key))) };
}
