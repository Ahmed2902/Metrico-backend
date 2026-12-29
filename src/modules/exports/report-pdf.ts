/**
 * Report snapshot to PDF (AHM-217). The cover carries what a reader must know before trusting the numbers: whether the report
 * is complete, which sources fed it and in what state, which sections were withheld and why, the courier mode, the period in the
 * store's time zone and the version. The sections follow, read from the stored snapshot only (the PDF never recomputes).
 *
 * A section has its own words (`sectionView`, the review, the profit and loss). One without them, such as an old snapshot, is written
 * generically: names in words, a missing value as "Unknown", lists capped with a note saying how many were left out.
 */
import { isProfitAndLossSnapshot, PROFIT_AND_LOSS_COLUMNS, profitAndLossView, reportMoney as money, sectionView, type SectionView } from '../reports/index.js';
import { ACCENT, BAD, GOOD, MUTED, PdfDocument, WARN, type RGB } from './pdf.js';

export interface ReportForPdf {
  id: string;
  type: string;
  title: string;
  period: { from: string; to: string; timezone: string };
  version: number;
  supersedesId: string | null;
  correctionReason: string | null;
  completeness: string;
  courierMode: string;
  createdAt: Date | string;
  missing: unknown;
  sources: unknown;
  content: unknown;
  isLatest?: boolean;
}

const MAX_LIST = 25;
const MAX_DEPTH = 6;
const STATUS_COLOR: Record<string, RGB> = { COMPLETE: GOOD, PARTIAL: WARN, BLOCKED: BAD };
const SECTION_TITLES: Record<string, string> = { review: 'Review', money: 'What you kept', commerce: 'Commerce', fulfilment: 'Fulfilment', courierOutcomes: 'Courier outcomes', dataQuality: 'Data quality', profitAndLoss: 'Profit and loss', adsReport: 'Ads', stockReport: 'Stock and reorder', productReport: 'Product profit', customerReport: 'Customers', monthCosts: 'Costs and expenses', owedMoney: 'Who owes what' };

/** `averageDeliveryDays` becomes "Average delivery days". */
export function words(key: string): string {
  const spaced = key.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function scalar(value: unknown): string {
  if (value === null || value === undefined) return 'Unknown';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return Number.isFinite(value) ? String(Math.round(value * 10_000) / 10_000) : 'Unknown';
  return String(value);
}
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function writeValue(doc: PdfDocument, label: string, value: unknown, indent: number, depth: number) {
  if (Array.isArray(value)) {
    if (value.length === 0) return doc.field(label, 'None', indent);
    if (value.every((v) => !isRecord(v) && !Array.isArray(v))) return doc.field(label, value.slice(0, MAX_LIST).map(scalar).join(', ') + (value.length > MAX_LIST ? ` ... and ${value.length - MAX_LIST} more` : ''), indent);
    doc.text(`${label} (${value.length})`, { bold: true, size: 9.5, indent, color: MUTED });
    value.slice(0, MAX_LIST).forEach((item, i) => {
      doc.text(`${i + 1}.`, { size: 9, indent: indent + 8, color: MUTED });
      writeValue(doc, '', item, indent + 16, depth + 1);
    });
    if (value.length > MAX_LIST) doc.text(`${value.length - MAX_LIST} more not shown. Export the table for the full list.`, { size: 8.5, indent: indent + 8, color: MUTED });
    return;
  }
  if (isRecord(value)) {
    if (depth >= MAX_DEPTH) return doc.field(label || 'Detail', 'Too detailed to print', indent);
    if (label) doc.text(label, { bold: true, size: 9.5, indent, color: MUTED });
    for (const [key, inner] of Object.entries(value)) writeValue(doc, words(key), inner, label ? indent + 10 : indent, depth + 1);
    return;
  }
  doc.field(label || 'Value', scalar(value), indent);
}

const change = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? `${value > 0 ? '+' : ''}${Math.round(value * 10) / 10}%` : 'no comparison');

/** The weekly, monthly and daily review: headline figures with their change, what moved, best sellers, decisions, goals, delivery. */
function writeReview(doc: PdfDocument, review: Record<string, unknown>) {
  const currency = review.currency;
  const heading = (title: string) => {
    doc.space(8);
    doc.text(title, { size: 12, bold: true, gapAfter: 3 });
  };
  const unavailable = (v: unknown) => (isRecord(v) && 'unavailable' in v ? String(v.unavailable ?? 'Could not be read') : null);
  const tag = (changePct: unknown) => (isRecord(review.comparison) && review.comparison.complete === false ? '' : `  (${change(changePct)})`);
  if ('actions' in review) {
    heading('What to do next');
    const actions = Array.isArray(review.actions) ? review.actions.filter(isRecord) : [];
    if (actions.length === 0) doc.text(unavailable(review.actions) ?? 'Nothing urgent right now.', { size: 9.5, color: MUTED });
    actions.forEach((a, i) => {
      doc.text(`${i + 1}. ${String(a.title ?? '')}${a.subject ? ` (${String(a.subject)})` : ''}`, { size: 9.5, bold: true });
      doc.text([String(a.action ?? ''), isRecord(a.atStake) ? `About ${money(a.atStake.amount, a.atStake.currency)} at stake.` : ''].filter(Boolean).join(' '), { size: 9.5, indent: 10 });
    });
  }
  if (isRecord(review.profit)) {
    heading('What you kept');
    const lines = Array.isArray(review.profit.lines) ? [...review.profit.lines, review.profit.netProfit].filter(isRecord) : [];
    if (lines.length === 0) doc.text(unavailable(review.profit) ?? 'Not available', { size: 9.5, color: MUTED });
    for (const l of lines) doc.field(String(l.label ?? ''), `${money(l.value, currency)}${tag(l.changePct)}`);
    for (const line of Array.isArray(review.profit.notes) ? review.profit.notes : []) doc.text(String(line), { size: 9, color: MUTED, indent: 4 });
  }
  heading('How the period went');
  const headline = Array.isArray(review.headline) ? review.headline.filter(isRecord) : [];
  if (headline.length === 0) doc.text(unavailable(review.headline) ?? 'Not available', { size: 9.5, color: MUTED });
  for (const m of headline) {
    const value = m.value === null || m.value === undefined ? 'Unknown' : m.unit === 'MONEY' ? money(m.value, currency) : m.unit === 'RATIO' ? `${scalar(m.value)}x` : scalar(m.value);
    doc.field(String(m.label ?? ''), `${value}${tag(m.changePct)}`);
  }
  for (const line of Array.isArray(review.why) ? review.why : []) doc.text(String(line), { size: 9, color: MUTED, indent: 4 });
  heading('Best sellers');
  const top = Array.isArray(review.topProducts) ? review.topProducts.filter(isRecord) : [];
  if (top.length === 0) doc.text(unavailable(review.topProducts) ?? 'No sales in this period.', { size: 9.5, color: MUTED });
  top.forEach((p, i) => doc.field(`${i + 1}. ${String(p.title ?? 'Unnamed product')}`, `${money(p.netRevenue, currency)}, ${scalar(p.unitsSold)} sold`));
  const watch = Array.isArray(review.watchlist) ? review.watchlist.filter(isRecord) : [];
  const hasActions = Array.isArray(review.actions) && review.actions.length > 0;
  if (watch.length > 0 || !hasActions) heading('Products to look at');
  if (watch.length === 0 && !hasActions) doc.text(unavailable(review.watchlist) ?? 'Nothing flagged.', { size: 9.5, color: MUTED });
  for (const w of watch) doc.field(String(w.title ?? 'Unnamed product'), `${words(String(w.issue ?? ''))}. ${String(w.detail ?? '')}`);
  const goals = isRecord(review.goals) && !('unavailable' in review.goals) ? review.goals : null;
  if (goals) {
    heading('Your goals');
    doc.field('Return on ad spend', goals.targetRoas === null || goals.targetRoas === undefined ? 'No target set' : `${scalar(goals.roas)}x against a target of ${scalar(goals.targetRoas)}x`);
    if (goals.revenueShareOfMonthlyTargetPct !== null && goals.revenueShareOfMonthlyTargetPct !== undefined) doc.field('Sales against the monthly target', `${scalar(goals.revenueShareOfMonthlyTargetPct)}%`);
  }
  const decisions = isRecord(review.decisions) && !('unavailable' in review.decisions) ? review.decisions : null;
  const recorded = Array.isArray(decisions?.recorded) ? decisions!.recorded.filter(isRecord) : [];
  const due = Array.isArray(decisions?.followUpsDue) ? decisions!.followUpsDue.filter(isRecord) : [];
  if (recorded.length || due.length) {
    heading('Decisions and results');
    for (const d of recorded) doc.field(d.kind === 'OUTCOME' ? 'Result' : 'Decision', String(d.title ?? ''));
    for (const d of due) doc.field('Check the result of', `${String(d.title ?? '')} (follow-up was due ${String(d.followUpOn ?? '')})`);
  }
  if (isRecord(review.delivery)) {
    heading('Delivery');
    doc.text(review.delivery.state === 'AVAILABLE' ? String(review.delivery.summary ?? 'Courier outcomes are in the courier section of the full report.') : String(review.delivery.reason ?? 'Delivery figures are not available.'), { size: 9.5, color: MUTED });
  }
}

/** The monthly profit and loss as a statement: the lines in the server's order, beside the month before. */
function writeProfitAndLoss(doc: PdfDocument, section: Record<string, unknown>) {
  const view = profitAndLossView(section);
  doc.text(`Amounts in ${view.currency}`, { size: 9, color: MUTED, gapAfter: 4 });
  if (view.closed) doc.text(view.closed, { size: 9, color: MUTED, gapAfter: 4 });
  doc.row('', [...PROFIT_AND_LOSS_COLUMNS], { color: MUTED, size: 8.5 });
  for (const part of view.sections) {
    doc.space(6);
    doc.text(part.title, { size: 9, bold: true, color: ACCENT });
    for (const row of part.rows) {
      doc.row(row.label, [row.value, row.previous, row.change], { bold: row.total });
      for (const remark of row.remarks) doc.text(remark, { size: 8, indent: 8, color: MUTED });
    }
  }
  if (view.assumed) {
    doc.space(8);
    doc.text(view.assumed, { size: 8.5, color: MUTED });
  }
}

/** One plain section: its lines, what to know about them, then its longer lists. */
function writeSection(doc: PdfDocument, view: SectionView) {
  for (const row of view.rows) doc.row(row.label, view.rows.some((r) => r.change) ? [row.value, row.change ?? ''] : [row.value], { bold: row.total });
  if (view.notes.length > 0) doc.space(6);
  for (const note of view.notes) doc.text(note, { size: 9, color: MUTED });
  for (const table of view.tables) {
    doc.space(10);
    doc.text(table.title, { size: 11, bold: true, gapAfter: 2 });
    if (table.rows.length === 0) doc.text(table.empty ?? 'None', { size: 9.5, color: MUTED });
    // Four columns or more share the page, so the names keep their room.
    const width = table.columns.length > 3 ? 68 : undefined;
    if (table.rows.length > 0 && table.columns.length > 0) doc.row('', table.columns, { color: MUTED, size: 8.5, width });
    for (const row of table.rows.slice(0, MAX_LIST)) {
      doc.row(row.label, row.cells, { width });
      if (row.detail) doc.text(row.detail, { size: 8, indent: 8, color: MUTED });
    }
    const more = Math.max(0, table.rows.length - MAX_LIST) + (table.more ?? 0);
    if (more > 0) doc.text(`${more} more not shown.`, { size: 8.5, color: MUTED });
  }
}

export function renderReportPdf(report: ReportForPdf): Buffer {
  const created = new Date(report.createdAt);
  const doc = new PdfDocument(`${report.title} ${report.period.from} to ${report.period.to}  |  Metrico`);
  doc.text('METRICO REPORT', { size: 9, bold: true, color: ACCENT, gapAfter: 4 });
  doc.text(report.title, { size: 22, bold: true, gapAfter: 2 });
  doc.text(`${report.period.from} to ${report.period.to}  (${report.period.timezone})`, { size: 11, color: MUTED, gapAfter: 8 });
  doc.badge(report.completeness === 'COMPLETE' ? 'Complete' : report.completeness === 'PARTIAL' ? 'Partial: see what is missing' : report.completeness, STATUS_COLOR[report.completeness] ?? MUTED);
  doc.space(6);
  doc.field('Version', `${report.version}${report.isLatest === false ? ' (superseded by a later version)' : ''}`);
  if (report.correctionReason) doc.field('Correction reason', report.correctionReason);
  doc.field('Courier mode', report.courierMode);
  doc.field('Created', Number.isNaN(created.getTime()) ? 'Unknown' : created.toISOString().replace('T', ' ').slice(0, 16) + ' UTC');
  doc.field('Report id', report.id);
  doc.space(6);
  doc.rule();

  doc.text('Sources', { size: 13, bold: true, gapAfter: 3 });
  const sources = Array.isArray(report.sources) ? report.sources : [];
  if (sources.length === 0) doc.text('Sources were not recorded.', { size: 9.5, color: MUTED });
  for (const s of sources) {
    const row = isRecord(s) ? s : {};
    doc.field(words(String(row.source ?? 'Source')), `${words(String(row.state ?? 'Unknown'))}${row.lastSuccessAt ? `, last success ${String(row.lastSuccessAt).slice(0, 16).replace('T', ' ')} UTC` : ', no successful sync recorded'}`);
  }
  doc.space(6);

  const missing = Array.isArray(report.missing) ? report.missing : [];
  doc.text('What is missing', { size: 13, bold: true, gapAfter: 3 });
  const unknownTotals = isProfitAndLossSnapshot(report.content) ? profitAndLossView((report.content as Record<string, unknown>).profitAndLoss).unknownTotals : [];
  if (unknownTotals.length > 0) doc.text(`Unknown this month: ${unknownTotals.join(', ')}. The statement says what is missing on each line.`, { size: 9.5, bold: true });
  else if (missing.length === 0) doc.text('Nothing. Every section was produced from sources that were ready.', { size: 9.5, color: MUTED });
  for (const m of missing) {
    const row = isRecord(m) ? m : {};
    doc.text(`${SECTION_TITLES[String(row.section)] ?? words(String(row.section ?? 'Section'))}: ${row.severity === 'WITHHELD' ? 'withheld' : 'disclosed'}`, { size: 9.5, bold: true });
    doc.text(String(row.reason ?? ''), { size: 9, indent: 8, color: MUTED, gapAfter: 3 });
  }

  const content = isRecord(report.content) ? report.content : {};
  let flows = false;
  for (const [section, value] of Object.entries(content)) {
    const view = sectionView(section, value);
    // Short sections follow each other; anything else starts a page.
    if (flows && view) doc.space(18);
    else doc.newPage();
    flows = view !== null;
    doc.text(view?.title ?? SECTION_TITLES[section] ?? words(section), { size: 16, bold: true, gapAfter: 4 });
    doc.rule();
    if (section === 'review' && isRecord(value)) writeReview(doc, value);
    else if (section === 'profitAndLoss' && isProfitAndLossSnapshot(content) && isRecord(value)) writeProfitAndLoss(doc, value);
    else if (view) writeSection(doc, view);
    else writeValue(doc, '', value, 0, 0);
  }
  return doc.build();
}
