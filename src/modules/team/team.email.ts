import { createHash } from 'node:crypto';

import { env } from '../../config/env.js';
import { escapeHtml, sendEmail } from '../auth/index.js';

export interface InviteEmailInput {
  to: string;
  storeName: string;
  inviterName: string | null;
  role: string;
  expiresAt: Date;
  openUrl: string;
  /** Changes on every send, so a resend is not swallowed as a duplicate. */
  sendKey: string;
}
export type InviteSender = (input: InviteEmailInput) => Promise<void>;

const ROLE_LINE: Record<string, string> = {
  ADMIN: 'Admin: runs the store day to day, including connections, costs and the team.',
  ANALYST: 'Analyst: works with the numbers, builds and exports reports.',
  VIEWER: 'Viewer: reads dashboards and recommendations. Cannot see costs or profit, export or change anything.',
};

/** Where an invited person goes: the app inside Shopify Admin when we know the app handle, otherwise Metrico's own site. */
export function openAppUrl(myshopifyDomain: string | null): string {
  if (env.SHOPIFY_APP_HANDLE && myshopifyDomain?.endsWith('.myshopify.com')) {
    const handle = myshopifyDomain.slice(0, -'.myshopify.com'.length);
    return `https://admin.shopify.com/store/${handle}/apps/${env.SHOPIFY_APP_HANDLE}`;
  }
  return env.FRONTEND_URL;
}

export const sendInviteEmail: InviteSender = async (input) => {
  const role = ROLE_LINE[input.role] ?? input.role;
  const who = input.inviterName ? `${input.inviterName} has` : 'You have been';
  const expiry = input.expiresAt.toISOString().slice(0, 10);
  const text = `${who} invited you to ${input.storeName} on Metrico.\n\nYour role — ${role}\n\nOpen Metrico from Shopify Admin with this address (${input.to}) to join:\n${input.openUrl}\n\nThis invitation expires on ${expiry}. If you were not expecting it, you can ignore this email.`;
  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#f7f6f2;font-family:Inter,ui-sans-serif,-apple-system,'Segoe UI',sans-serif;color:#24282d;"><div style="max-width:520px;margin:32px auto;background:#fff;border-radius:12px;padding:32px;"><h1 style="font-size:20px;margin:0 0 12px;">Join ${escapeHtml(input.storeName)} on Metrico</h1><p style="margin:0 0 12px;">${escapeHtml(who)} invited you to see how ${escapeHtml(input.storeName)} is doing.</p><p style="margin:0 0 20px;color:#555;">${escapeHtml(role)}</p><p style="margin:0 0 24px;"><a href="${escapeHtml(input.openUrl)}" style="background:#24282d;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;display:inline-block;">Open Metrico</a></p><p style="margin:0;color:#777;font-size:13px;">Sign in to Shopify with ${escapeHtml(input.to)}. This invitation expires on ${escapeHtml(expiry)}. If you were not expecting it, ignore this email.</p></div></body></html>`;
  await sendEmail({
    to: input.to,
    subject: `${input.inviterName ?? 'Someone'} invited you to ${input.storeName} on Metrico`,
    text,
    html,
    idempotencyKey: `metrico-team-invite/${createHash('sha256').update(input.sendKey).digest('hex')}`,
  });
};
