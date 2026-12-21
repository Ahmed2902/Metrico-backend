import { createHash } from 'node:crypto';

import { escapeHtml, sendEmail } from '../auth/index.js';
import { openAppUrl } from '../team/index.js';
import type { AlertCondition, NoticeKey } from './sync-alerts.repository.js';

export const PROVIDER_LABEL: Record<string, string> = { SHOPIFY: 'Shopify', META: 'Meta', TIKTOK: 'TikTok', GOOGLE_ADS: 'Google Ads', BOSTA: 'Bosta' };

const LINES: Record<AlertCondition, (provider: string) => { headline: string; detail: string }> = {
  STALE: (p) => ({ headline: `${p} has not synced for over 26 hours`, detail: 'Metrico is holding back recommendations that depend on it until it syncs again.' }),
  BUDGET_PAUSED: (p) => ({ headline: `${p} syncing is paused for today`, detail: 'It reached its daily data limit. Syncing picks up again when the daily limit resets.' }),
  REAUTH_REQUIRED: (p) => ({ headline: `${p} needs to be reconnected`, detail: 'Its access was withdrawn or expired. Open Metrico, go to Connections and reconnect it.' }),
  IMPORT_FAILED: (p) => ({ headline: `The last ${p} import failed`, detail: 'Metrico tries again on its own. If you keep getting this email, reply to us.' }),
};

export type SyncAlertEmail = { to: string; storeName: string; myshopifyDomain: string; day: string; alerts: NoticeKey[]; operator: boolean };
export type SyncAlertSender = (email: SyncAlertEmail) => Promise<void>;

export function describeAlert(key: NoticeKey) {
  return LINES[key.condition as AlertCondition](PROVIDER_LABEL[key.provider] ?? key.provider);
}

export const sendSyncAlertEmail: SyncAlertSender = async ({ to, storeName, myshopifyDomain, day, alerts, operator }) => {
  const lines = alerts.map(describeAlert);
  const openUrl = openAppUrl(myshopifyDomain);
  const count = alerts.length === 1 ? '1 sync issue' : `${alerts.length} sync issues`;
  const subject = operator ? `[Metrico ops] ${storeName} (${myshopifyDomain}): ${count}` : `Metrico: ${storeName} needs attention`;
  const text = `${storeName} has ${count}:\n\n${lines.map((l) => `- ${l.headline}. ${l.detail}`).join('\n')}\n\nOpen Metrico:\n${openUrl}\n\nYou get one email per issue per day.`;
  const items = lines.map((l) => `<li style="margin:0 0 12px;"><strong>${escapeHtml(l.headline)}.</strong><br><span style="color:#555;">${escapeHtml(l.detail)}</span></li>`).join('');
  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#f7f6f2;font-family:Inter,ui-sans-serif,-apple-system,'Segoe UI',sans-serif;color:#24282d;"><div style="max-width:520px;margin:32px auto;background:#fff;border-radius:12px;padding:32px;"><h1 style="font-size:20px;margin:0 0 12px;">${escapeHtml(storeName)} has ${escapeHtml(count)}</h1><ul style="padding-left:18px;margin:0 0 24px;">${items}</ul><p style="margin:0 0 24px;"><a href="${escapeHtml(openUrl)}" style="background:#24282d;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;display:inline-block;">Open Metrico</a></p><p style="margin:0;color:#777;font-size:13px;">You get one email per issue per day.</p></div></body></html>`;
  const keys = alerts.map((a) => `${a.provider}:${a.condition}`).sort().join(',');
  await sendEmail({ to, subject, text, html, idempotencyKey: `metrico-sync-alert/${createHash('sha256').update(`${day}|${myshopifyDomain}|${to}|${keys}`).digest('hex')}` });
};
