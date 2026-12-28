/**
 * The weekly and monthly review email. Pure: a stored snapshot goes in, subject, text and HTML come out.
 * It reads only the snapshot (never recomputes), shows an unknown figure as "Unknown" with its reason, and says in the first
 * lines when the report is partial.
 */
import { escapeHtml } from '../auth/index.js';
import type { EmailInput } from './schedule-email.js';
import { missingLines } from './schedule-email.js';

type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

export function money(value: number | null | undefined, currency: string | null): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'Unknown';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency ?? 'USD', maximumFractionDigits: Math.abs(value) >= 1000 ? 0 : 2 }).format(value);
  } catch {
    return String(value);
  }
}
const plain = (value: number | null | undefined, digits = 2) => (value === null || value === undefined || !Number.isFinite(value) ? 'Unknown' : String(Math.round(value * 10 ** digits) / 10 ** digits));

/** "+12.5%" / "-3%" / "n/a". Colour says good or bad using goodWhen; a flat or unknown change has no colour. */
export function changeText(changePct: number | null | undefined): string {
  if (changePct === null || changePct === undefined || !Number.isFinite(changePct)) return 'no comparison';
  const sign = changePct > 0 ? '+' : '';
  return `${sign}${Math.round(changePct * 10) / 10}%`;
}
export function changeTone(changePct: number | null | undefined, goodWhen: string): 'good' | 'bad' | 'flat' {
  if (changePct === null || changePct === undefined || !Number.isFinite(changePct) || changePct === 0 || goodWhen === 'NONE') return 'flat';
  return (changePct > 0) === (goodWhen === 'UP') ? 'good' : 'bad';
}
const TONE = { good: '#1a7f4b', bad: '#b42318', flat: '#6b7280' } as const;

function formatMetric(metric: Raw, currency: string | null): string {
  if (metric.value === null || metric.value === undefined) return 'Unknown';
  if (metric.unit === 'MONEY') return money(metric.value, currency);
  if (metric.unit === 'RATIO') return `${plain(metric.value)}×`;
  return plain(metric.value, 0);
}

const ISSUE_LABEL: Record<string, string> = { OUT_OF_STOCK: 'Out of stock', LOW_STOCK: 'Low stock', HIGH_RETURNS: 'High returns', STALLED: 'Stopped selling', LOSING_MONEY: 'Losing money' };

export function isReviewSnapshot(content: unknown): boolean {
  return isRecord(content) && isRecord(content.review);
}

export function buildReviewEmail(input: EmailInput) {
  const { snapshot } = input;
  const review = (snapshot.content as Raw).review as Raw;
  const currency: string | null = typeof review.currency === 'string' ? review.currency : null;
  const monthly = review.period?.frequency === 'MONTHLY';
  const partial = snapshot.completeness !== 'COMPLETE';
  const missing = missingLines(snapshot);
  const period = `${snapshot.period.from} to ${snapshot.period.to}`;
  const subject = `${partial ? 'Partial: ' : ''}${snapshot.title}, ${period}`;
  const headline: Raw[] = Array.isArray(review.headline) ? review.headline : [];
  const top: Raw[] = Array.isArray(review.topProducts) ? review.topProducts : [];
  const watch: Raw[] = Array.isArray(review.watchlist) ? review.watchlist : [];
  const goals: Raw | null = isRecord(review.goals) && !('unavailable' in review.goals) ? review.goals : null;
  const delivery: Raw | null = isRecord(review.delivery) ? review.delivery : null;
  const unavailable = (v: unknown) => (isRecord(v) && 'unavailable' in v ? String(v.unavailable ?? 'Could not be read') : null);
  const why: string[] = Array.isArray(review.why) ? review.why.map(String) : [];
  // Reports saved before this existed always had a comparison.
  const isCompared = review.comparison?.complete !== false;
  const tag = (l: Raw) => (isCompared ? ` (${changeText(l.changePct)})` : '');
  const compare = monthly ? 'the month before' : review.period?.frequency === 'DAILY' ? 'the day before' : 'the week before';
  const decisions: Raw | null = isRecord(review.decisions) && !('unavailable' in review.decisions) ? review.decisions : null;
  const recorded: Raw[] = Array.isArray(decisions?.recorded) ? decisions!.recorded : [];
  const dueFollowUps: Raw[] = Array.isArray(decisions?.followUpsDue) ? decisions!.followUpsDue : [];
  const decisionLines = [...recorded.map((d) => `${d.kind === 'OUTCOME' ? 'Result' : 'Decision'}: ${d.title}`), ...dueFollowUps.map((d) => `Check the result of: ${d.title} (follow-up was due ${d.followUpOn})`)];

  // Reports saved before these two sections existed have neither.
  const profit: Raw | null = isRecord(review.profit) ? review.profit : null;
  const profitRows: Raw[] = Array.isArray(profit?.lines) ? [...profit!.lines, profit!.netProfit] : [];
  const missingNames = profitRows.filter((l) => l.value === null && l.key !== 'netProfit').map((l) => String(l.label).replace(/^Less /, '').toLowerCase());
  const profitNotes: string[] = profitRows.length ? [...(typeof profit!.marginPct === 'number' ? [`You kept ${plain(profit!.marginPct, 1)}% of net sales.`] : []), ...profit!.notes.map(String), ...(missingNames.length ? [`Net profit needs every line. Still incomplete: ${missingNames.join(', ')}. Open Money to see what to fill in.`] : [])] : [];
  const actions: Raw[] = Array.isArray(review.actions) ? review.actions : [];
  // "Nothing flagged" under a list of things to do would contradict it.
  const showWatch = watch.length > 0 || actions.length === 0;
  const worth = (a: Raw) => (isRecord(a.atStake) ? `About ${money(a.atStake.amount, a.atStake.currency)}${a.atStake.days ? ` over ${plain(a.atStake.days, 0)} days` : ''} at stake.` : '');

  const goalLines: string[] = [];
  if (goals) {
    if (goals.targetRoas !== null && goals.targetRoas !== undefined) goalLines.push(`Return on ad spend: ${plain(goals.roas)}× against a target of ${plain(goals.targetRoas)}× (${goals.roasMet === null ? 'not enough data to judge' : goals.roasMet ? 'on target' : 'below target'}).`);
    else goalLines.push('No target return on ad spend is set. Set one in the Brain so verdicts can judge campaigns.');
    if (monthly) {
      goalLines.push(goals.revenueShareOfMonthlyTargetPct === null || goals.revenueShareOfMonthlyTargetPct === undefined ? 'No monthly sales target is set in the Brain.' : `Sales reached ${plain(goals.revenueShareOfMonthlyTargetPct, 1)}% of the monthly target of ${money(goals.monthlyRevenueTarget, currency)}.`);
    }
  }
  const deliveryLine = delivery ? (delivery.state === 'AVAILABLE' ? String(delivery.summary ?? 'Courier outcomes are in the full report.') : String(delivery.reason ?? 'Delivery figures are not available.')) : null;

  const text = [
    snapshot.title,
    `${period} (${snapshot.period.timezone})${isCompared ? `, compared with ${compare}` : ''}`,
    '',
    ...(partial ? [`PARTIAL REPORT. Missing: ${missing.length ? missing.join(' | ') : 'some sources were not ready'}`, ''] : []),
    ...('actions' in review ? ['What to do next', ...(actions.length ? actions.flatMap((a, i) => [`  ${i + 1}. ${a.title}${a.subject ? ` (${a.subject})` : ''}`, `     ${[a.action, worth(a)].filter(Boolean).join(' ')}`]) : [`  ${unavailable(review.actions) ?? 'Nothing urgent right now.'}`]), ''] : []),
    ...(profit ? ['What you kept', ...(profitRows.length ? profitRows.map((l) => `  ${l.label}: ${money(l.value, currency)}${tag(l)}`) : [`  ${unavailable(profit) ?? 'Not available'}`]), ...profitNotes.map((l) => `  ${l}`), ''] : []),
    'How the period went',
    ...(headline.length ? headline.map((m) => `  ${m.label}: ${formatMetric(m, currency)}${tag(m)}`) : [`  ${unavailable(review.headline) ?? 'Not available'}`]),
    ...why.map((l) => `  ${l}`),
    '',
    'Best sellers',
    ...(top.length ? top.map((p, i) => `  ${i + 1}. ${p.title ?? 'Unnamed product'}: ${money(p.netRevenue, currency)}, ${plain(p.unitsSold, 0)} sold`) : [`  ${unavailable(review.topProducts) ?? 'No sales in this period.'}`]),
    '',
    ...(showWatch ? ['Products to look at', ...(watch.length ? watch.map((w) => `  ${ISSUE_LABEL[w.issue] ?? w.issue}: ${w.title ?? 'Unnamed product'}. ${w.detail}`) : [`  ${unavailable(review.watchlist) ?? 'Nothing flagged.'}`]), ''] : []),
    ...(goalLines.length ? ['Your goals', ...goalLines.map((l) => `  ${l}`), ''] : []),
    ...(decisionLines.length ? ['Decisions and results', ...decisionLines.map((l) => `  ${l}`), ''] : []),
    ...(deliveryLine ? ['Delivery', `  ${deliveryLine}`, ''] : []),
    input.linkUrl ? `Open the full report (link valid for 30 days): ${input.linkUrl}` : '',
    input.pdfAttached ? 'The full report is attached as a PDF.' : '',
    `Open Metrico: ${input.openUrl}`,
    ...(input.unsubscribeUrl ? ['', `Stop receiving this report: ${input.unsubscribeUrl}`] : []),
  ].filter((line, i, all) => !(line === '' && all[i - 1] === '')).join('\n');

  const heading = (label: string) => `<h3 style="margin:22px 0 8px;font-size:13px;letter-spacing:0.04em;text-transform:uppercase;color:#6b7280;">${escapeHtml(label)}</h3>`;
  const row = (left: string, right: string, extra = '') => `<tr><td style="padding:6px 0;border-bottom:1px solid #f0f0f0;">${left}</td><td style="padding:6px 0;border-bottom:1px solid #f0f0f0;text-align:right;white-space:nowrap;">${right}${extra}</td></tr>`;
  const table = (rows: string[]) => `<table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;font-size:14px;">${rows.join('')}</table>`;
  const note = (message: string) => `<p style="margin:0;font-size:14px;color:#6b7280;">${escapeHtml(message)}</p>`;

  const changeTag = (l: Raw) => !isCompared ? '' : ` <span style="color:${TONE[changeTone(l.changePct, l.goodWhen)]};font-size:12px;margin-left:8px;">${escapeHtml(changeText(l.changePct))}</span>`;
  const headlineHtml = headline.length
    ? table(
        headline.map((m) => {
          return row(escapeHtml(m.label), `<strong>${escapeHtml(formatMetric(m, currency))}</strong>`, changeTag(m));
        }),
      )
    : note(unavailable(review.headline) ?? 'Not available');
  const topHtml = top.length
    ? table(top.map((p, i) => row(`${i + 1}. ${escapeHtml(String(p.title ?? 'Unnamed product'))}`, `<strong>${escapeHtml(money(p.netRevenue, currency))}</strong>`, ` <span style="color:#6b7280;font-size:12px;margin-left:8px;">${escapeHtml(plain(p.unitsSold, 0))} sold</span>`)))
    : note(unavailable(review.topProducts) ?? 'No sales in this period.');
  const watchHtml = watch.length
    ? table(watch.map((w) => row(`<strong>${escapeHtml(String(w.title ?? 'Unnamed product'))}</strong><br><span style="color:#6b7280;font-size:12px;">${escapeHtml(String(w.detail))}</span>`, `<span style="font-size:12px;color:#b42318;">${escapeHtml(ISSUE_LABEL[w.issue] ?? String(w.issue))}</span>`)))
    : note(unavailable(review.watchlist) ?? 'Nothing flagged.');

  const actionsHtml = actions.length
    ? actions.map((a, i) => `<div style="margin:0 0 10px;padding:12px 14px;background:#f7f6f2;border-radius:10px;font-size:14px;"><strong>${i + 1}. ${escapeHtml(String(a.title))}</strong>${a.subject ? ` <span style="color:#6b7280;">${escapeHtml(String(a.subject))}</span>` : ''}<br>${escapeHtml(String(a.action))}${worth(a) ? `<br><span style="color:#6b7280;font-size:12px;">${escapeHtml(worth(a))}</span>` : ''}</div>`).join('')
    : note(unavailable(review.actions) ?? 'Nothing urgent right now.');
  const profitHtml = profitRows.length
    ? table(profitRows.map((l, i) => row(i === profitRows.length - 1 ? `<strong>${escapeHtml(String(l.label))}</strong>` : escapeHtml(String(l.label)), `<strong>${escapeHtml(money(l.value, currency))}</strong>`, changeTag(l)))) + profitNotes.map((l) => `<p style="margin:10px 0 0;font-size:13px;color:#6b7280;">${escapeHtml(l)}</p>`).join('')
    : note(unavailable(profit) ?? 'Not available');

  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#f7f6f2;font-family:Inter,ui-sans-serif,-apple-system,'Segoe UI',sans-serif;color:#24282d;line-height:1.5;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;"><tr><td align="center">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border:1px solid #e7e7e7;border-radius:16px;">
<tr><td style="padding:28px 32px 4px;font-size:16px;font-weight:800;letter-spacing:-0.02em;">METRICO</td></tr>
<tr><td style="padding:8px 32px 28px;">
<h1 style="margin:0 0 4px;font-size:24px;letter-spacing:-0.02em;">${escapeHtml(snapshot.title)}</h1>
<p style="margin:0 0 14px;color:#6b7280;font-size:13px;">${escapeHtml(period)} (${escapeHtml(snapshot.period.timezone)})${isCompared ? `, compared with ${escapeHtml(compare)}` : ''}</p>
${partial ? `<div style="margin:0 0 12px;padding:10px 12px;background:#fff7e6;border:1px solid #f3d9a4;border-radius:8px;font-size:13px;"><strong>Partial report.</strong> ${missing.length ? missing.map(escapeHtml).join('<br>') : 'Some sources were not ready.'}</div>` : ''}
${'actions' in review ? `${heading('What to do next')}${actionsHtml}\n` : ''}${profit ? `${heading('What you kept')}${profitHtml}\n` : ''}${heading('How the period went')}${headlineHtml}
${why.length ? why.map((l) => `<p style="margin:10px 0 0;font-size:13px;color:#6b7280;">${escapeHtml(l)}</p>`).join('') : ''}
${heading('Best sellers')}${topHtml}
${showWatch ? `${heading('Products to look at')}${watchHtml}` : ''}
${goalLines.length ? `${heading('Your goals')}${goalLines.map((l) => `<p style="margin:0 0 6px;font-size:14px;">${escapeHtml(l)}</p>`).join('')}` : ''}
${decisionLines.length ? `${heading('Decisions and results')}${decisionLines.map((l) => `<p style="margin:0 0 6px;font-size:14px;">${escapeHtml(l)}</p>`).join('')}` : ''}
${deliveryLine ? `${heading('Delivery')}${note(deliveryLine)}` : ''}
<p style="margin:26px 0 0;font-size:13px;">${input.pdfAttached ? 'The full report is attached as a PDF.' : ''}${input.linkUrl ? `<a href="${escapeHtml(input.linkUrl)}" style="color:#4f56c9;">Open the full report</a> (link valid for 30 days).` : ''}</p>
<p style="margin:8px 0 0;font-size:13px;"><a href="${escapeHtml(input.openUrl)}" style="color:#4f56c9;">Open Metrico</a></p>
${input.unsubscribeUrl ? `<p style="margin:22px 0 0;font-size:12px;color:#6b7280;">You get this because someone at the store added you. <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:#6b7280;">Unsubscribe</a></p>` : ''}
</td></tr></table></td></tr></table></body></html>`;
  return { subject, text, html };
}
