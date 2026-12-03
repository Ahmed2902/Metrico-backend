import { describe, expect, it } from 'vitest';

import {
  canTransition,
  isPlatformOperator,
  mayStartMetaOAuth,
  merchantCanWithdraw,
  merchantMessage,
  META_BETA_STATUSES,
  parseIdentifier,
  parseOperatorIds,
  resolveAccessMode,
  shouldPurgeIdentifier,
} from '../../../src/modules/meta-beta-access/meta-beta-access.policy.js';

describe('Meta beta access policy (AHM-141)', () => {
  it('accepts one email or one numeric Facebook User ID and nothing else', () => {
    expect(parseIdentifier('  Jane@Example.COM ')).toEqual({ ok: true, kind: 'EMAIL', value: 'jane@example.com' });
    expect(parseIdentifier('1234567890')).toEqual({ ok: true, kind: 'FACEBOOK_USER_ID', value: '1234567890' });
    for (const bad of ['', '   ', 'not an identifier', 'a@b', '12', 'facebook.com/jane', 'x'.repeat(400)]) {
      expect(parseIdentifier(bad).ok).toBe(false);
    }
  });

  it('only moves forward and never leaves a terminal state', () => {
    expect(canTransition('PENDING', 'INVITATION_SENT')).toBe(true);
    expect(canTransition('INVITATION_SENT', 'ACCEPTED')).toBe(true);
    expect(canTransition('PENDING', 'ACCEPTED')).toBe(false); // acceptance is never inferred from submit
    for (const terminal of ['DECLINED_BLOCKED', 'WITHDRAWN', 'EXPIRED'] as const) {
      for (const to of META_BETA_STATUSES) expect(canTransition(terminal, to)).toBe(false);
    }
  });

  it('lets a merchant withdraw only before acceptance', () => {
    expect(merchantCanWithdraw('PENDING')).toBe(true);
    expect(merchantCanWithdraw('INVITATION_SENT')).toBe(true);
    expect(merchantCanWithdraw('ACCEPTED')).toBe(false);
  });

  it('clears the raw identifier once it is no longer needed', () => {
    expect(shouldPurgeIdentifier('PENDING')).toBe(false);
    expect(shouldPurgeIdentifier('INVITATION_SENT')).toBe(false);
    for (const s of ['ACCEPTED', 'DECLINED_BLOCKED', 'WITHDRAWN', 'EXPIRED'] as const) {
      expect(shouldPurgeIdentifier(s)).toBe(true);
    }
  });

  it('fails closed to manual_beta unless self-serve is explicitly approved', () => {
    expect(resolveAccessMode(undefined, undefined)).toBe('manual_beta');
    expect(resolveAccessMode('self_serve', undefined)).toBe('manual_beta');
    expect(resolveAccessMode('self_serve', 'false')).toBe('manual_beta');
    expect(resolveAccessMode('self-serve', 'true')).toBe('manual_beta'); // typo
    expect(resolveAccessMode('manual_beta', 'true')).toBe('manual_beta');
    expect(resolveAccessMode('self_serve', 'true')).toBe('self_serve');
  });

  it('allows OAuth only for an accepted request while the manual gate is on', () => {
    expect(mayStartMetaOAuth('manual_beta', null)).toBe(false);
    expect(mayStartMetaOAuth('manual_beta', 'PENDING')).toBe(false);
    expect(mayStartMetaOAuth('manual_beta', 'INVITATION_SENT')).toBe(false);
    expect(mayStartMetaOAuth('manual_beta', 'DECLINED_BLOCKED')).toBe(false);
    expect(mayStartMetaOAuth('manual_beta', 'ACCEPTED')).toBe(true);
    expect(mayStartMetaOAuth('self_serve', null)).toBe(true);
  });

  it('has no operators unless some are configured', () => {
    expect(isPlatformOperator('u1', parseOperatorIds(undefined))).toBe(false);
    expect(isPlatformOperator('u1', parseOperatorIds(''))).toBe(false);
    expect(isPlatformOperator(undefined, parseOperatorIds('u1'))).toBe(false);
    expect(isPlatformOperator('U1', parseOperatorIds(' u1 , u2 '))).toBe(true);
    expect(isPlatformOperator('u3', parseOperatorIds('u1,u2'))).toBe(false);
  });

  it('never describes a Tester invitation as access to an ad account', () => {
    expect(merchantMessage('INVITATION_SENT')).not.toMatch(/ad account access|admin/i);
    expect(merchantMessage('ACCEPTED')).toMatch(/permission/i);
  });
});
