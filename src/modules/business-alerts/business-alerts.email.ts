import { createHash } from 'node:crypto';

import { escapeHtml, sendEmail } from '../auth/index.js';
import { openAppUrl } from '../team/index.js';
import type { BusinessAlert } from './business-alert-rules.js';

export type BusinessAlertEmail = { to: string; storeName: string; myshopifyDomain: string; week: string; alerts: BusinessAlert[] };
export type BusinessAlertSender = (email: BusinessAlertEmail) => Promise<void>;

/** Pure: the subject, text and HTML of one alert email. */
export function buildBusinessAlertEmail(input: { storeName: string; alerts: BusinessAlert[]; openUrl: string }) {
  const count = input.alerts.length === 1 ? '1 thing' : `${input.alerts.length} things`;
  const subject = `Metrico: ${count} to look at in ${input.storeName}`;
  const text = [
    `${input.storeName}: ${count} to look at`,
    '',
    ...input.alerts.flatMap((a) => [`- ${a.headline}. ${a.detail}`, ...a.items.map((i) => `    ${i}`)]),
    '',
    `Open Metrico: ${input.openUrl}`,
    '',
    'You get each alert at most once a week. Turn these emails off in Settings.',
  ].join('\n');
  const items = input.alerts
    .map(
      (a) =>
        `<li style="margin:0 0 14px;"><strong>${escapeHtml(a.headline)}.</strong><br><span style="color:#555;">${escapeHtml(a.detail)}</span>${a.items.length ? `<ul style="margin:6px 0 0;padding-left:18px;color:#24282d;">${a.items.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>` : ''}</li>`,
    )
    .join('');
  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#f7f6f2;font-family:Inter,ui-sans-serif,-apple-system,'Segoe UI',sans-serif;color:#24282d;"><div style="max-width:520px;margin:32px auto;background:#fff;border-radius:12px;padding:32px;"><h1 style="font-size:20px;margin:0 0 12px;">${escapeHtml(input.storeName)}: ${escapeHtml(count)} to look at</h1><ul style="padding-left:18px;margin:0 0 24px;">${items}</ul><p style="margin:0 0 24px;"><a href="${escapeHtml(input.openUrl)}" style="background:#24282d;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;display:inline-block;">Open Metrico</a></p><p style="margin:0;color:#777;font-size:13px;">You get each alert at most once a week. Turn these emails off in Settings.</p></div></body></html>`;
  return { subject, text, html };
}

export const sendBusinessAlertEmail: BusinessAlertSender = async ({ to, storeName, myshopifyDomain, week, alerts }) => {
  const mail = buildBusinessAlertEmail({ storeName, alerts, openUrl: openAppUrl(myshopifyDomain) });
  const keys = alerts.map((a) => a.condition).sort().join(',');
  await sendEmail({ to, ...mail, idempotencyKey: `metrico-business-alert/${createHash('sha256').update(`${week}|${myshopifyDomain}|${to}|${keys}`).digest('hex')}` });
};
