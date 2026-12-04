import { describe, expect, it } from 'vitest';

import {
  buildNoticeEmail,
  ownerAddress,
  ownerSql,
} from '../../../src/modules/meta-beta-access/meta-beta-access.email.js';

const notice = {
  requestId: '3f1c3a52-6a53-4f8e-9d0a-0d7f6a2b9c11',
  facebookId: '100012345678901',
  storeName: 'Acme <b>Shop</b>',
  storeDomain: 'acme.myshopify.com',
  storeId: 'store-1',
  requesterEmail: 'owner@acme.test',
  submittedAt: new Date('2026-12-04T10:00:00Z'),
};

describe('Meta beta owner email', () => {
  it('carries the Facebook ID, the store and the ready-to-run SQL', () => {
    const { subject, text } = buildNoticeEmail(notice);
    expect(subject).toContain('acme.myshopify.com');
    expect(text).toContain('Facebook ID: 100012345678901');
    expect(text).toContain('owner@acme.test');
    expect(text).toContain(ownerSql(notice.requestId).accept);
    expect(text).toContain(ownerSql(notice.requestId).decline);
    expect(text).toMatch(/Tester/);
  });

  it('tells the owner which ID is being replaced when the merchant switches accounts', () => {
    const { text, html } = buildNoticeEmail({ ...notice, previousFacebookId: '100000000000001' });
    expect(text).toContain('Switching from: 100000000000001');
    expect(html).toContain('Switching from:');
    expect(buildNoticeEmail({ ...notice, previousFacebookId: notice.facebookId }).text).not.toContain('Switching from');
    expect(buildNoticeEmail(notice).text).not.toContain('Switching from');
  });

  it('escapes merchant-controlled text in the HTML body', () => {
    const { html } = buildNoticeEmail(notice);
    expect(html).not.toContain('<b>Shop</b>');
    expect(html).toContain('Acme &lt;b&gt;Shop&lt;/b&gt;');
  });

  it('writes SQL that only touches the one request', () => {
    expect(ownerSql(notice.requestId).accept).toBe(
      `UPDATE "MetaBetaAccessRequest" SET "status" = 'ACCEPTED', "updatedAt" = now() WHERE "id" = '${notice.requestId}';`,
    );
  });
});

describe('ownerAddress (recipient comes from RESEND_FROM)', () => {
  it.each([
    ['hello@metrico.app', 'hello@metrico.app'],
    ['Metrico <hello@metrico.app>', 'hello@metrico.app'],
    ['  "Metrico Team" <no-reply@mail.metrico.app> ', 'no-reply@mail.metrico.app'],
  ])('reads %j', (from, expected) => {
    expect(ownerAddress(from)).toBe(expected);
  });

  it.each([undefined, '', '   ', 'Metrico', 'Metrico <not-an-address>'])('rejects %j', (from) => {
    expect(ownerAddress(from)).toBeNull();
  });
});
