/**
 * The email for a scheduled report (AHM-219). Pure: a stored snapshot goes in, subject, text and HTML come out.
 * A partial report is sent, and says what is missing in the first lines, never further down. A missing figure reads "Unknown".
 */
import { escapeHtml } from '../auth/index.js';
import { isProfitAndLossSnapshot, sectionView, type SectionTable } from '../reports/index.js';
import { buildProfitAndLossEmail } from './profit-and-loss-email.js';
import { buildReviewEmail, changeTone, isReviewSnapshot } from './review-email.js';

export interface EmailSnapshot {
  title: string;
  period: { from: string; to: string; timezone: string };
  version: number;
  completeness: string;
  courierMode: string;
  missing: unknown;
  content: unknown;
}
export interface Figure {
  label: string;
  value: string;
  change?: string | null;
  tone?: 'good' | 'bad' | 'flat';
  total?: boolean;
}

const SKIP_KEYS = new Set(['links', 'fix', 'path', 'id', 'ids', 'sources', 'sample', 'withoutDates']);
const MAX_PER_SECTION = 8;
/** The first rows of a list. The full report has the rest. */
const ROWS_IN_EMAIL = 5;
const TONE = { good: '#1a7f4b', bad: '#b42318', flat: '#6b7280' } as const;
const SECTION_TITLES: Record<string, string> = { money: 'What you kept', commerce: 'Commerce', fulfilment: 'Fulfilment', courierOutcomes: 'Courier outcomes', dataQuality: 'Data quality', profitAndLoss: 'Profit and loss', adsReport: 'Ads', stockReport: 'Stock and reorder', productReport: 'Product profit', customerReport: 'Customers', monthCosts: 'Costs and expenses', owedMoney: 'Who owes what' };
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function words(key: string): string {
  const spaced = key.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
function scalar(value: unknown): string {
  if (value === null || value === undefined) return 'Unknown';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return Number.isFinite(value) ? String(Math.round(value * 100) / 100) : 'Unknown';
  return String(value);
}

/** The headline figures of one section: the first few plain values, with value-state objects read as their value or "Unknown". */
export function figuresOf(section: unknown): Figure[] {
  const out: Figure[] = [];
  const walk = (node: unknown, label: string, depth: number) => {
    if (out.length >= MAX_PER_SECTION || depth > 3) return;
    if (isRecord(node)) {
      if ('state' in node && ('value' in node || node.state !== 'AVAILABLE')) {
        out.push({ label, value: node.state === 'AVAILABLE' || 'value' in node ? scalar(node.value) : 'Unknown' });
        return;
      }
      for (const [key, inner] of Object.entries(node)) if (!SKIP_KEYS.has(key)) walk(inner, words(key), depth + 1);
      return;
    }
    if (Array.isArray(node)) return;
    if (label) out.push({ label, value: scalar(node) });
  };
  walk(section, '', 0);
  return out;
}

export interface EmailInput {
  snapshot: EmailSnapshot;
  /** A 30-day public link, for the link format. */
  linkUrl: string | null;
  /** True when the PDF is attached. */
  pdfAttached: boolean;
  /** Only for outside recipients. */
  unsubscribeUrl: string | null;
  openUrl: string;
}

export function missingLines(snapshot: EmailSnapshot): string[] {
  return (Array.isArray(snapshot.missing) ? snapshot.missing : []).map((m) => {
    const row = isRecord(m) ? m : {};
    return `${SECTION_TITLES[String(row.section)] ?? words(String(row.section ?? 'Section'))}: ${String(row.reason ?? 'not available')}`;
  });
}

interface EmailSection {
  title: string;
  figures: Figure[];
  notes: string[];
  tables: SectionTable[];
}
const left = (table: SectionTable) => Math.max(0, table.rows.length - ROWS_IN_EMAIL) + (table.more ?? 0);
const moreText = (table: SectionTable) => `${left(table).toLocaleString('en-US')} more in the full report.`;

/** The sections of a report in words, as text and as HTML. */
export function emailSections(content: unknown): { text: string[]; html: string } {
  const sections = (isRecord(content) ? Object.entries(content) : []).map(([key, value]): EmailSection => {
    const view = sectionView(key, value);
    if (!view) return { title: SECTION_TITLES[key] ?? words(key), figures: figuresOf(value), notes: [], tables: [] };
    return { title: view.title, figures: view.rows.map((r) => ({ label: r.label, value: r.value, change: r.change, tone: changeTone(r.changePct, r.goodWhen ?? 'NONE'), total: r.total })), notes: view.notes, tables: view.tables.filter((t) => t.inEmail) };
  }).filter((s) => s.figures.length > 0);
  const text = sections.flatMap((s) => [
    s.title, ...s.figures.map((f) => `  ${f.label}: ${f.value}${f.change ? ` (${f.change})` : ''}`),
    ...s.tables.flatMap((t) => [
      '', `  ${t.title}`, ...(t.rows.length === 0 ? [`    ${t.empty ?? 'None'}`] : []),
      ...t.rows.slice(0, ROWS_IN_EMAIL).map((r) => `    ${r.label}${r.detail ? ` (${r.detail})` : ''}${r.cells.length > 0 ? `: ${r.cells.map((c, i) => `${t.columns[i]} ${c}`).join(', ')}` : ''}`),
      ...(left(t) > 0 ? [`    ${moreText(t)}`] : []),
    ]),
    ...(s.tables.length > 0 ? [''] : []), ...s.notes.map((n) => `  ${n}`), '',
  ]);
  const cell = 'padding:4px 0 4px 8px;text-align:right;vertical-align:top;';
  const table = (t: SectionTable) => {
    const rows = t.rows.slice(0, ROWS_IN_EMAIL).map((r) => `<tr><td style="padding:4px 0;">${escapeHtml(r.label)}${r.detail ? `<br><span style="font-size:12px;color:#6b7280;">${escapeHtml(r.detail)}</span>` : ''}</td>${r.cells.map((c) => `<td style="${cell}white-space:nowrap;">${escapeHtml(c)}</td>`).join('')}</tr>`).join('');
    const head = t.columns.length > 0 && t.rows.length > 0 ? `<tr><td></td>${t.columns.map((c) => `<td style="${cell}font-size:12px;color:#6b7280;">${escapeHtml(c)}</td>`).join('')}</tr>` : '';
    return `<h4 style="margin:14px 0 4px;font-size:13px;">${escapeHtml(t.title)}</h4>${t.rows.length === 0 ? `<p style="margin:0;font-size:13px;color:#6b7280;">${escapeHtml(t.empty ?? 'None')}</p>` : `<table cellspacing="0" cellpadding="0" style="width:100%;font-size:13px;border-collapse:collapse;">${head}${rows}</table>`}${left(t) > 0 ? `<p style="margin:4px 0 0;font-size:12px;color:#6b7280;">${moreText(t)}</p>` : ''}`;
  };
  const html = sections
    .map((s) => `<h3 style="margin:18px 0 6px;font-size:14px;">${escapeHtml(s.title)}</h3><table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;font-size:14px;">${s.figures
      .map((f) => `<tr><td style="padding:3px 0;${f.total ? 'font-weight:700;border-top:1px solid #e7e7e7;' : 'color:#6b7280;'}">${escapeHtml(f.label)}</td><td style="padding:3px 0;text-align:right;font-weight:600;${f.total ? 'border-top:1px solid #e7e7e7;' : ''}">${escapeHtml(f.value)}${f.change ? ` <span style="color:${TONE[f.tone ?? 'flat']};font-size:12px;font-weight:400;margin-left:8px;">${escapeHtml(f.change)}</span>` : ''}</td></tr>`)
      .join('')}</table>${s.tables.map(table).join('')}${s.notes.map((n) => `<p style="margin:8px 0 0;font-size:13px;color:#6b7280;">${escapeHtml(n)}</p>`).join('')}`)
    .join('');
  return { text, html };
}

export function buildReportEmail(input: EmailInput) {
  if (isReviewSnapshot(input.snapshot.content)) return buildReviewEmail(input);
  if (isProfitAndLossSnapshot(input.snapshot.content)) return buildProfitAndLossEmail(input);
  const { snapshot } = input;
  const partial = snapshot.completeness !== 'COMPLETE';
  const missing = missingLines(snapshot);
  const period = `${snapshot.period.from} to ${snapshot.period.to}`;
  const subject = `${partial ? 'Partial: ' : ''}${snapshot.title}, ${period}`;
  const sections = emailSections(snapshot.content);

  const text = [
    `${snapshot.title}`,
    `${period} (${snapshot.period.timezone}), version ${snapshot.version}`,
    '',
    ...(partial ? [`PARTIAL REPORT. Missing: ${missing.length ? missing.join(' | ') : 'some sources were not ready'}`, ''] : []),
    ...sections.text,
    input.pdfAttached ? 'The full report is attached as a PDF.' : '',
    input.linkUrl ? `Open the full report (link valid for 30 days): ${input.linkUrl}` : '',
    `Open Metrico: ${input.openUrl}`,
    ...(input.unsubscribeUrl ? ['', `Stop receiving this report: ${input.unsubscribeUrl}`] : []),
  ].filter((line, i, all) => !(line === '' && all[i - 1] === '')).join('\n');

  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#f7f6f2;font-family:Inter,ui-sans-serif,-apple-system,'Segoe UI',sans-serif;color:#24282d;line-height:1.5;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;"><tr><td align="center">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border:1px solid #e7e7e7;border-radius:16px;">
<tr><td style="padding:28px 32px 4px;font-size:16px;font-weight:800;letter-spacing:-0.02em;">METRICO</td></tr>
<tr><td style="padding:8px 32px 28px;">
<h1 style="margin:0 0 4px;font-size:22px;letter-spacing:-0.02em;">${escapeHtml(snapshot.title)}</h1>
<p style="margin:0 0 14px;color:#6b7280;font-size:13px;">${escapeHtml(period)} (${escapeHtml(snapshot.period.timezone)}), version ${snapshot.version}</p>
${partial ? `<div style="margin:0 0 12px;padding:10px 12px;background:#fff7e6;border:1px solid #f3d9a4;border-radius:8px;font-size:13px;"><strong>Partial report.</strong> ${missing.length ? missing.map(escapeHtml).join('<br>') : 'Some sources were not ready.'}</div>` : ''}
${sections.html}
<p style="margin:22px 0 0;font-size:13px;">${input.pdfAttached ? 'The full report is attached as a PDF.' : ''}${input.linkUrl ? `<a href="${escapeHtml(input.linkUrl)}" style="color:#4f56c9;">Open the full report</a> (link valid for 30 days).` : ''}</p>
<p style="margin:8px 0 0;font-size:13px;"><a href="${escapeHtml(input.openUrl)}" style="color:#4f56c9;">Open Metrico</a></p>
${input.unsubscribeUrl ? `<p style="margin:22px 0 0;font-size:12px;color:#6b7280;">You get this because someone at the store added you. <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:#6b7280;">Unsubscribe</a></p>` : ''}
</td></tr></table></td></tr></table></body></html>`;
  return { subject, text, html };
}

/** The mail sent to the store's owners when a scheduled report could not be made at all. */
export function buildSkippedEmail(input: { title: string; period: { from: string; to: string }; reasons: string[]; openUrl: string }) {
  const period = `${input.period.from} to ${input.period.to}`;
  const subject = `Scheduled report skipped: ${input.title}, ${period}`;
  const text = [`Your scheduled report "${input.title}" for ${period} was not sent, because nothing could be produced yet:`, ...input.reasons.map((r) => `  - ${r}`), '', `Check your connections: ${input.openUrl}`].join('\n');
  const html = `<!doctype html><html lang="en"><body style="font-family:Inter,ui-sans-serif,-apple-system,'Segoe UI',sans-serif;color:#24282d;line-height:1.6;"><h2 style="margin:0 0 8px;">Scheduled report skipped</h2><p>Your scheduled report <strong>${escapeHtml(input.title)}</strong> for ${escapeHtml(period)} was not sent, because nothing could be produced yet:</p><ul>${input.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul><p><a href="${escapeHtml(input.openUrl)}">Check your connections</a></p></body></html>`;
  return { subject, text, html };
}
