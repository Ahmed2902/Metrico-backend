/**
 * Temporary pre-tax-ID Meta access gate (AHM-141, policy in AHM-140).
 *
 * Pure rules only. A merchant submits a Facebook ID, the owner is emailed, adds that person as a Tester
 * in the Meta app and sets the request to ACCEPTED in the database by hand. Only an ACCEPTED request lets
 * the merchant start the existing Meta OAuth flow. Nothing here calls Meta.
 */

export const META_BETA_STATUSES = ['PENDING', 'ACCEPTED', 'DECLINED'] as const;
export type MetaBetaStatus = (typeof META_BETA_STATUSES)[number];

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

const NUMERIC_ID = /^[0-9]{5,32}$/;
const USERNAME = /^[a-z0-9.]{5,50}$/i;
// profile.php?id=… and facebook.com/<username> links, with or without a scheme, www. or m. prefix.
const PROFILE_LINK = /^(?:https?:\/\/)?(?:www\.|m\.|web\.)?(?:facebook|fb)\.com\/(.+)$/i;

export type FacebookIdCheck = { ok: true; value: string } | { ok: false; reason: string };

/**
 * Accepts a numeric Facebook ID, a Facebook profile link or a profile username, and keeps only the
 * ID or username. Anything else (an email, a password, a token) is rejected so it is never stored.
 */
export function parseFacebookId(raw: string): FacebookIdCheck {
  const input = raw.trim();
  if (input.length === 0) return { ok: false, reason: 'Enter your Facebook ID.' };
  if (input.length > 300) return { ok: false, reason: 'That value is too long.' };
  if (NUMERIC_ID.test(input)) return { ok: true, value: input };

  const link = PROFILE_LINK.exec(input);
  if (link) {
    const path = link[1]!;
    const profileId = /^profile\.php\?(?:[^#]*&)?id=([0-9]{5,32})(?:[&#]|$)/i.exec(path);
    if (profileId) return { ok: true, value: profileId[1]! };
    const username = /^([a-z0-9.]{5,50})\/?(?:[?#].*)?$/i.exec(path);
    if (username && !/^(profile\.php|people|pages|groups|login|share)$/i.test(username[1]!)) {
      return { ok: true, value: username[1]! };
    }
    return { ok: false, reason: 'That link does not point to a personal Facebook profile.' };
  }
  if (USERNAME.test(input)) return { ok: true, value: input };
  return { ok: false, reason: 'Enter the numeric Facebook ID, or the link to your Facebook profile.' };
}

/** What a merchant may see about their own request. */
export function merchantMessage(status: MetaBetaStatus): string {
  switch (status) {
    case 'PENDING':
      return 'Your request was sent. We add you in Meta by hand, so this can take some time. Reload this page later to check.';
    case 'ACCEPTED':
      return 'Your request is accepted. Accept Meta’s tester invitation first, then connect Meta Ads.';
    case 'DECLINED':
      return 'We could not approve this request. Check your Facebook ID and send it again, or contact support.';
  }
}
