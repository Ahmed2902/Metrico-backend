/**
 * Temporary pre-tax-ID Meta access gate (AHM-141, policy in AHM-140).
 *
 * Pure rules only. A merchant submits a Facebook identifier, a Metrico operator adds that person as
 * a Tester in Meta for Developers by hand, and only an operator-confirmed ACCEPTED request lets the
 * merchant start the existing Meta OAuth flow. Nothing here calls Meta.
 */

export const META_BETA_STATUSES = [
  'PENDING',
  'INVITATION_SENT',
  'ACCEPTED',
  'DECLINED_BLOCKED',
  'WITHDRAWN',
  'EXPIRED',
] as const;
export type MetaBetaStatus = (typeof META_BETA_STATUSES)[number];

export const META_BETA_IDENTIFIER_KINDS = ['EMAIL', 'FACEBOOK_USER_ID'] as const;
export type MetaBetaIdentifierKind = (typeof META_BETA_IDENTIFIER_KINDS)[number];

/** A request in one of these states still needs a person to act, so a store has at most one. */
export const ACTIVE_STATUSES: readonly MetaBetaStatus[] = ['PENDING', 'INVITATION_SENT', 'ACCEPTED'];
const TERMINAL_STATUSES: readonly MetaBetaStatus[] = ['DECLINED_BLOCKED', 'WITHDRAWN', 'EXPIRED'];

const TRANSITIONS: Record<MetaBetaStatus, readonly MetaBetaStatus[]> = {
  PENDING: ['INVITATION_SENT', 'DECLINED_BLOCKED', 'WITHDRAWN', 'EXPIRED'],
  INVITATION_SENT: ['ACCEPTED', 'DECLINED_BLOCKED', 'WITHDRAWN', 'EXPIRED'],
  ACCEPTED: ['DECLINED_BLOCKED', 'EXPIRED'],
  DECLINED_BLOCKED: [],
  WITHDRAWN: [],
  EXPIRED: [],
};

export function canTransition(from: MetaBetaStatus, to: MetaBetaStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function isTerminal(status: MetaBetaStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

/** The merchant may withdraw only while the operator has not confirmed acceptance. */
export function merchantCanWithdraw(status: MetaBetaStatus): boolean {
  return status === 'PENDING' || status === 'INVITATION_SENT';
}

/**
 * The raw email or Facebook User ID is personal data kept only while an operator still needs it:
 * until the invitation is accepted or the request ends.
 */
export function shouldPurgeIdentifier(status: MetaBetaStatus): boolean {
  return status === 'ACCEPTED' || isTerminal(status);
}

export type AccessMode = 'manual_beta' | 'self_serve';

/**
 * Fails closed: self-serve needs the mode to be exactly `self_serve` AND an explicit approval
 * confirmation. A typo, a missing value or an issued tax ID alone never opens self-serve.
 */
export function resolveAccessMode(
  mode: string | undefined,
  approvalConfirmed: string | undefined,
): AccessMode {
  return mode?.trim() === 'self_serve' && approvalConfirmed?.trim() === 'true'
    ? 'self_serve'
    : 'manual_beta';
}

/** Only an accepted request lets a merchant start OAuth while the manual gate is on. */
export function mayStartMetaOAuth(mode: AccessMode, status: MetaBetaStatus | null): boolean {
  return mode === 'self_serve' || status === 'ACCEPTED';
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,63}$/;
const FACEBOOK_USER_ID = /^[0-9]{5,32}$/;

export type IdentifierCheck =
  | { ok: true; kind: MetaBetaIdentifierKind; value: string }
  | { ok: false; reason: string };

/** Exactly one identifier: an email address or a numeric Facebook User ID. Nothing else is kept. */
export function parseIdentifier(raw: string): IdentifierCheck {
  const value = raw.trim();
  if (value.length === 0) return { ok: false, reason: 'Enter an email or a Facebook User ID.' };
  if (value.length > 320) return { ok: false, reason: 'That value is too long.' };
  if (FACEBOOK_USER_ID.test(value)) return { ok: true, kind: 'FACEBOOK_USER_ID', value };
  if (EMAIL.test(value)) return { ok: true, kind: 'EMAIL', value: value.toLowerCase() };
  return { ok: false, reason: 'Enter a Facebook account email or a numeric Facebook User ID.' };
}

/** What a merchant may see about their own request. Never the identifier or operator notes. */
export function merchantMessage(status: MetaBetaStatus): string {
  switch (status) {
    case 'PENDING':
      return 'Your request is waiting for manual review. This can take some time.';
    case 'INVITATION_SENT':
      return 'Meta sent you an invitation. Accept it in Meta or in your Facebook notifications.';
    case 'ACCEPTED':
      return 'Access confirmed. Connect Meta Ads and choose an ad account you already have permission to use.';
    case 'DECLINED_BLOCKED':
      return 'We could not approve this request. Contact support to discuss next steps.';
    case 'WITHDRAWN':
      return 'You withdrew this request. You can submit a new one.';
    case 'EXPIRED':
      return 'This request expired. You can submit a new one.';
  }
}

/** Shown to the operator next to every request. The invitation is always a manual action. */
export const OPERATOR_INSTRUCTIONS = [
  'In Meta for Developers, open App Roles and add the person as a Tester. Do not use Admin or Developer.',
  'Do not invite them into the Metrico Business Portfolio.',
  'Mark Invitation sent only after you have sent the invitation in Meta.',
  'Mark Accepted only after you have checked the Meta App Dashboard. Never infer it from the form, a timer or an OAuth attempt.',
] as const;

/** Comma-separated user IDs. An empty or missing value means no operator exists. */
export function parseOperatorIds(raw: string | undefined): ReadonlySet<string> {
  return new Set(
    (raw ?? '')
      .split(',')
      .map((id) => id.trim().toLowerCase())
      .filter((id) => id.length > 0),
  );
}

export function isPlatformOperator(userId: string | undefined, operators: ReadonlySet<string>): boolean {
  return Boolean(userId) && operators.has(userId!.toLowerCase());
}
