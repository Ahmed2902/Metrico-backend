import { describe, expect, it } from 'vitest';

import {
  mayStartMetaOAuth,
  merchantMessage,
  parseFacebookId,
  resolveAccessMode,
} from '../../../src/modules/meta-beta-access/meta-beta-access.policy.js';

describe('Meta beta policy', () => {
  it('lets only an ACCEPTED request start OAuth while the gate is on', () => {
    expect(mayStartMetaOAuth('manual_beta', null)).toBe(false);
    expect(mayStartMetaOAuth('manual_beta', 'PENDING')).toBe(false);
    expect(mayStartMetaOAuth('manual_beta', 'DECLINED')).toBe(false);
    expect(mayStartMetaOAuth('manual_beta', 'ACCEPTED')).toBe(true);
    expect(mayStartMetaOAuth('self_serve', null)).toBe(true);
  });

  it('fails closed to manual_beta unless both self-serve values are exact', () => {
    expect(resolveAccessMode(undefined, undefined)).toBe('manual_beta');
    expect(resolveAccessMode('self_serve', undefined)).toBe('manual_beta');
    expect(resolveAccessMode('self-serve', 'true')).toBe('manual_beta');
    expect(resolveAccessMode('self_serve', 'yes')).toBe('manual_beta');
    expect(resolveAccessMode(' self_serve ', ' true ')).toBe('self_serve');
  });

  it('tells the accepted merchant to accept the tester invitation first', () => {
    expect(merchantMessage('ACCEPTED')).toMatch(/tester invitation/i);
    expect(merchantMessage('PENDING')).toMatch(/sent/i);
  });
});

describe('parseFacebookId', () => {
  it.each([
    ['100012345678901', '100012345678901'],
    ['  100012345678901 ', '100012345678901'],
    ['https://www.facebook.com/profile.php?id=100012345678901', '100012345678901'],
    ['facebook.com/profile.php?id=100012345678901&sk=about', '100012345678901'],
    ['https://m.facebook.com/profile.php?foo=1&id=100012345678901', '100012345678901'],
    ['https://www.facebook.com/jane.doe.42', 'jane.doe.42'],
    ['https://facebook.com/jane.doe.42/?ref=bookmarks', 'jane.doe.42'],
    ['jane.doe.42', 'jane.doe.42'],
  ])('accepts %s', (input, expected) => {
    expect(parseFacebookId(input)).toEqual({ ok: true, value: expected });
  });

  it.each([
    '',
    '   ',
    'jane@example.com',
    'hunter2 hunter2',
    'EAAG1234567890abcdefTOKEN==',
    'https://www.facebook.com/groups/12345',
    'https://www.facebook.com/profile.php',
    'https://evil.example/profile.php?id=100012345678901',
    '1234',
    'x'.repeat(301),
  ])('rejects %j so it is never stored', (input) => {
    expect(parseFacebookId(input).ok).toBe(false);
  });
});
