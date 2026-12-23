import { createHash } from 'node:crypto';

import { escapeHtml, sendEmail } from '../auth/index.js';
import { openAppUrl } from '../team/index.js';

export interface UrgentAlertEmailItem { dedupeKey: string; headline: string; detail: string; screen: string }
export type UrgentAlertEmail = { to: string; storeName: string; myshopifyDomain: string; alerts: UrgentAlertEmailItem[] };
export type UrgentAlertSender = (email: UrgentAlertEmail) => Promise<void>;

/** Pure: the subject, text and HTML of one urgent email. */
export function buildUrgentAlertEmail(input: { storeName: string; alerts: UrgentAlertEmailItem[]; openUrl: string }) {
  const subject = input.alerts.length === 1 ? `${input.storeName}: ${input.alerts[0]!.headline}` : `${input.storeName}: ${input.alerts.length} things need you today`;
  const footer = 'You get each alert at most once a day. Choose which ones you get, and your quiet hours, in Settings.';
  const text = [...input.alerts.flatMap((a) => [`${a.headline}`, a.detail, `See it in Metrico, on ${a.screen}.`, '']), `Open Metrico: ${input.openUrl}`, '', footer].join('\n');
  const items = input.alerts
    .map((a) => `<li style="margin:0 0 16px;"><strong>${escapeHtml(a.headline)}</strong><br><span style="color:#555;">${escapeHtml(a.detail)}</span><br><span style="color:#555;">See it in Metrico, on ${escapeHtml(a.screen)}.</span></li>`)
    .join('');
  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#f7f6f2;font-family:Inter,ui-sans-serif,-apple-system,'Segoe UI',sans-serif;color:#24282d;"><div style="max-width:520px;margin:32px auto;background:#fff;border:1px solid #e6e4dd;border-radius:12px;padding:28px;"><h1 style="font-size:18px;margin:0 0 16px;">${escapeHtml(input.storeName)}</h1><ul style="margin:0 0 20px;padding-left:18px;line-height:1.5;">${items}</ul><a href="${escapeHtml(input.openUrl)}" style="display:inline-block;background:#24282d;color:#fff;text-decoration:none;border-radius:8px;padding:10px 16px;">Open Metrico</a><p style="color:#777;font-size:12px;margin:20px 0 0;">${footer}</p></div></body></html>`;
  return { subject, text, html };
}

export const sendUrgentAlertEmail: UrgentAlertSender = async ({ to, storeName, myshopifyDomain, alerts }) => {
  const mail = buildUrgentAlertEmail({ storeName, alerts, openUrl: openAppUrl(myshopifyDomain) });
  const keys = alerts.map((a) => a.dedupeKey).sort().join(',');
  await sendEmail({ to, ...mail, idempotencyKey: `metrico-urgent-alert/${createHash('sha256').update(`${myshopifyDomain}|${to}|${keys}`).digest('hex')}` });
};
