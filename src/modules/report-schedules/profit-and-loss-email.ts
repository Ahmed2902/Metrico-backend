/** The email of a saved monthly profit and loss (AHM-325). Pure: a stored snapshot goes in, subject, text and HTML come out. */
import { escapeHtml } from '../auth/index.js';
import { PROFIT_AND_LOSS_COLUMNS, profitAndLossView, type ProfitAndLossRow } from '../reports/index.js';
import { emailSections, missingLines, type EmailInput } from './schedule-email.js';

export function buildProfitAndLossEmail(input: EmailInput) {
  const { snapshot } = input;
  const view = profitAndLossView((snapshot.content as { profitAndLoss: unknown }).profitAndLoss);
  const partial = snapshot.completeness !== 'COMPLETE';
  const missing = missingLines(snapshot);
  const period = `${snapshot.period.from} to ${snapshot.period.to}`;
  const subject = `${partial ? 'Partial: ' : ''}${snapshot.title}, ${period}`;
  // Said before the table: an Unknown total must not be found by accident.
  const unknown = view.unknownTotals.length > 0 ? `Unknown this month: ${view.unknownTotals.join(', ')}. The lines below say what is missing.` : null;

  // The month-end pack has more behind the statement.
  const more = emailSections(Object.fromEntries(Object.entries(snapshot.content as Record<string, unknown>).filter(([key]) => key !== 'profitAndLoss')));

  const text = [
    snapshot.title,
    `${period} (${snapshot.period.timezone}), in ${view.currency}, version ${snapshot.version}`,
    '',
    ...(partial ? [`PARTIAL REPORT. ${missing.length ? missing.join(' | ') : 'Some sources were not ready.'}`, ''] : []),
    ...(view.closed ? [view.closed, ''] : []),
    ...(unknown ? [unknown, ''] : []),
    ...view.sections.flatMap((s) => [
      s.title,
      ...s.rows.flatMap((r) => [`  ${r.label}: ${r.value} (month before: ${r.previous}, change: ${r.change})`, ...r.remarks.map((remark) => `    ${remark}`)]),
      '',
    ]),
    ...(view.assumed ? [view.assumed, ''] : []),
    ...more.text,
    ...(input.pdfAttached ? ['The full report is attached as a PDF.'] : []),
    ...(input.linkUrl ? [`Open the full report (link valid for 30 days): ${input.linkUrl}`] : []),
    `Open Metrico: ${input.openUrl}`,
    ...(input.unsubscribeUrl ? ['', `Stop receiving this report: ${input.unsubscribeUrl}`] : []),
  ].join('\n');

  const cell = 'padding:4px 0 4px 8px;text-align:right;white-space:nowrap;';
  const row = (r: ProfitAndLossRow) => {
    const style = r.total ? 'font-weight:700;border-top:1px solid #e7e7e7;' : '';
    return `<tr><td style="padding:4px 0;${style}">${escapeHtml(r.label)}</td><td style="${cell}${style}">${escapeHtml(r.value)}</td><td style="${cell}${style}color:#6b7280;">${escapeHtml(r.previous)}</td><td style="${cell}${style}color:#6b7280;">${escapeHtml(r.change)}</td></tr>${r.remarks.map((remark) => `<tr><td colspan="4" style="padding:0 0 4px;font-size:12px;color:#6b7280;">${escapeHtml(remark)}</td></tr>`).join('')}`;
  };
  const head = `<tr><td></td>${PROFIT_AND_LOSS_COLUMNS.map((c) => `<td style="${cell}font-size:12px;color:#6b7280;">${c}</td>`).join('')}</tr>`;
  const sections = view.sections.map((s) => `<tr><td colspan="4" style="padding:14px 0 4px;font-size:12px;font-weight:700;color:#6b7280;">${escapeHtml(s.title)}</td></tr>${s.rows.map(row).join('')}`).join('');
  const box = (body: string) => `<div style="margin:0 0 12px;padding:10px 12px;background:#fff7e6;border:1px solid #f3d9a4;border-radius:8px;font-size:13px;">${body}</div>`;
  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#f7f6f2;font-family:Inter,ui-sans-serif,-apple-system,'Segoe UI',sans-serif;color:#24282d;line-height:1.5;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;"><tr><td align="center">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;background:#ffffff;border:1px solid #e7e7e7;border-radius:16px;">
<tr><td style="padding:28px 32px 4px;font-size:16px;font-weight:800;letter-spacing:-0.02em;">METRICO</td></tr>
<tr><td style="padding:8px 32px 28px;">
<h1 style="margin:0 0 4px;font-size:22px;letter-spacing:-0.02em;">${escapeHtml(snapshot.title)}</h1>
<p style="margin:0 0 14px;color:#6b7280;font-size:13px;">${escapeHtml(period)} (${escapeHtml(snapshot.period.timezone)}), in ${escapeHtml(view.currency)}, version ${snapshot.version}</p>
${partial ? box(`<strong>Partial report.</strong> ${missing.length ? missing.map(escapeHtml).join('<br>') : 'Some sources were not ready.'}`) : ''}${unknown ? box(escapeHtml(unknown)) : ''}${view.closed ? `<p style="margin:0 0 12px;font-size:13px;color:#6b7280;">${escapeHtml(view.closed)}</p>` : ''}
<table cellspacing="0" cellpadding="0" style="width:100%;font-size:13px;border-collapse:collapse;">${head}${sections}</table>
${view.assumed ? `<p style="margin:16px 0 0;font-size:12px;color:#6b7280;">${escapeHtml(view.assumed)}</p>` : ''}${more.html}
<p style="margin:22px 0 0;font-size:13px;">${input.pdfAttached ? 'The full report is attached as a PDF.' : ''}${input.linkUrl ? `<a href="${escapeHtml(input.linkUrl)}" style="color:#4f56c9;">Open the full report</a> (link valid for 30 days).` : ''}</p>
<p style="margin:8px 0 0;font-size:13px;"><a href="${escapeHtml(input.openUrl)}" style="color:#4f56c9;">Open Metrico</a></p>
${input.unsubscribeUrl ? `<p style="margin:22px 0 0;font-size:12px;color:#6b7280;">You get this because someone at the store added you. <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:#6b7280;">Unsubscribe</a></p>` : ''}
</td></tr></table></td></tr></table></body></html>`;
  return { subject, text, html };
}
