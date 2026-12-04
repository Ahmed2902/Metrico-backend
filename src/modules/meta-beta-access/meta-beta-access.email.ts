import { createHash } from 'node:crypto';

import { env } from '../../config/env.js';
import { AppError } from '../../errors/app-error.js';
import { escapeHtml, sendEmail } from '../auth/auth.email.js';

export interface MetaBetaRequestNotice {
  requestId: string;
  facebookId: string;
  /** Set when the merchant is switching from a different ID, so the owner knows to replace it. */
  previousFacebookId?: string | null;
  storeName: string;
  storeDomain: string;
  storeId: string;
  requesterEmail: string | null;
  submittedAt: Date;
}

export interface MetaBetaNotifier {
  notifyRequest(notice: MetaBetaRequestNotice): Promise<void>;
}

/** The two statements the owner runs once the person is added as a Tester in the Meta app. */
export function ownerSql(requestId: string) {
  return {
    accept: `UPDATE "MetaBetaAccessRequest" SET "status" = 'ACCEPTED', "updatedAt" = now() WHERE "id" = '${requestId}';`,
    decline: `UPDATE "MetaBetaAccessRequest" SET "status" = 'DECLINED', "updatedAt" = now() WHERE "id" = '${requestId}';`,
  };
}

export function buildNoticeEmail(notice: MetaBetaRequestNotice) {
  const sql = ownerSql(notice.requestId);
  const changed = Boolean(notice.previousFacebookId && notice.previousFacebookId !== notice.facebookId);
  const lines = [
    `A merchant asked for access to the Metrico Meta beta.`,
    ``,
    `Facebook ID: ${notice.facebookId}`,
    ...(changed ? [`Switching from: ${notice.previousFacebookId} (the merchant sent a different ID)`] : []),
    `Store: ${notice.storeName} (${notice.storeDomain})`,
    `Requested by: ${notice.requesterEmail ?? 'unknown'}`,
    `Request ID: ${notice.requestId}`,
    ``,
    `1. In Meta for Developers, open the Metrico app > App roles > Roles > Add People.`,
    `2. Choose Tester and enter the Facebook ID above. Do not use Admin or Developer.`,
    `3. Once added, run this in the database to let them use Meta OAuth:`,
    `   ${sql.accept}`,
    ``,
    `To decline instead: ${sql.decline}`,
  ];
  const subject = `Meta beta access requested: ${notice.storeDomain}`;
  const code = (value: string) =>
    `<pre style="margin:0 0 12px;padding:12px;background:#f4f4f4;border-radius:8px;font-size:12px;white-space:pre-wrap;word-break:break-all;">${escapeHtml(value)}</pre>`;
  const html = `<!doctype html><html lang="en"><body style="font-family:Inter,ui-sans-serif,-apple-system,'Segoe UI',sans-serif;color:#24282d;line-height:1.6;">
<h2 style="margin:0 0 12px;">Meta beta access requested</h2>
<p style="margin:0 0 4px;"><strong>Facebook ID:</strong> ${escapeHtml(notice.facebookId)}</p>
${changed ? `<p style="margin:0 0 4px;"><strong>Switching from:</strong> ${escapeHtml(notice.previousFacebookId!)}</p>` : ''}
<p style="margin:0 0 4px;"><strong>Store:</strong> ${escapeHtml(notice.storeName)} (${escapeHtml(notice.storeDomain)})</p>
<p style="margin:0 0 4px;"><strong>Requested by:</strong> ${escapeHtml(notice.requesterEmail ?? 'unknown')}</p>
<p style="margin:0 0 16px;"><strong>Request ID:</strong> ${escapeHtml(notice.requestId)}</p>
<ol style="padding-left:20px;">
<li>In Meta for Developers, open the Metrico app &gt; App roles &gt; Roles &gt; Add People.</li>
<li>Choose <strong>Tester</strong> and enter the Facebook ID above. Do not use Admin or Developer.</li>
<li>Once added, run this in the database to let them use Meta OAuth:</li>
</ol>
${code(sql.accept)}
<p style="margin:0 0 4px;">To decline instead:</p>
${code(sql.decline)}
</body></html>`;
  return { subject, text: lines.join('\n'), html };
}

/**
 * The owner is notified at the RESEND_FROM address. It may be written `Metrico <hello@metrico.app>`, so
 * the bare address is taken from inside the angle brackets.
 */
export function ownerAddress(from: string | undefined): string | null {
  const value = from?.trim();
  if (!value) return null;
  const bracketed = /<([^<>\s]+@[^<>\s]+)>/.exec(value);
  const address = bracketed ? bracketed[1]! : value;
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address) ? address : null;
}

export class ResendMetaBetaNotifier implements MetaBetaNotifier {
  async notifyRequest(notice: MetaBetaRequestNotice): Promise<void> {
    const to = ownerAddress(env.RESEND_FROM);
    if (!to) {
      throw new AppError('Meta beta notifications are not configured', 503, 'META_BETA_NOTIFY_NOT_CONFIGURED');
    }
    const { subject, text, html } = buildNoticeEmail(notice);
    // A resubmission changes the ID or the time, so it sends again; a retried identical call does not.
    const fingerprint = createHash('sha256')
      .update(`${notice.requestId}:${notice.facebookId}:${notice.submittedAt.toISOString()}`)
      .digest('hex');
    await sendEmail({
      to,
      subject,
      text,
      html,
      idempotencyKey: `metrico-meta-beta/${fingerprint}`,
    });
  }
}
