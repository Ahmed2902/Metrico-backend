/**
 * Report snapshot to PDF (AHM-217). The cover carries what a reader must know before trusting the numbers: whether the report
 * is complete, which sources fed it and in what state, which sections were withheld and why, the courier mode, the period in the
 * store's time zone and the version. The sections follow, read from the stored snapshot only (the PDF never recomputes).
 *
 * Section content has a different shape per report type, so it is written generically: names in words, a missing value as
 * "Unknown", lists capped with a note saying how many were left out. Nothing is rounded or re-derived here.
 */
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
const SECTION_TITLES: Record<string, string> = { commerce: 'Commerce', fulfilment: 'Fulfilment', courierOutcomes: 'Courier outcomes', dataQuality: 'Data quality' };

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
  if (missing.length === 0) doc.text('Nothing. Every section was produced from sources that were ready.', { size: 9.5, color: MUTED });
  for (const m of missing) {
    const row = isRecord(m) ? m : {};
    doc.text(`${SECTION_TITLES[String(row.section)] ?? words(String(row.section ?? 'Section'))}: ${row.severity === 'WITHHELD' ? 'withheld' : 'disclosed'}`, { size: 9.5, bold: true });
    doc.text(String(row.reason ?? ''), { size: 9, indent: 8, color: MUTED, gapAfter: 3 });
  }

  const content = isRecord(report.content) ? report.content : {};
  for (const [section, value] of Object.entries(content)) {
    doc.newPage();
    doc.text(SECTION_TITLES[section] ?? words(section), { size: 16, bold: true, gapAfter: 4 });
    doc.rule();
    writeValue(doc, '', value, 0, 0);
  }
  return doc.build();
}
