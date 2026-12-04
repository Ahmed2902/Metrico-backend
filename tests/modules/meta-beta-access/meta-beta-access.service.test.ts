import { describe, expect, it } from 'vitest';

import type {
  MetaBetaNotifier,
  MetaBetaRequestNotice,
} from '../../../src/modules/meta-beta-access/meta-beta-access.email.js';
import type {
  MetaBetaAccessRepository,
  RequestRow,
} from '../../../src/modules/meta-beta-access/meta-beta-access.repository.js';
import { MetaBetaAccessService } from '../../../src/modules/meta-beta-access/meta-beta-access.service.js';

const NOW = new Date('2026-12-04T10:00:00Z');

/** In-memory stand-in with the same one-row-per-store rule as the database unique index. */
class FakeRepository {
  rows = new Map<string, RequestRow>();
  private seq = 0;

  async findByStore(storeId: string) {
    return this.rows.get(storeId) ?? null;
  }
  async submit(input: { storeId: string; facebookId: string }) {
    const existing = this.rows.get(input.storeId);
    const previousFacebookId = existing?.facebookId ?? null;
    const row: RequestRow = existing ?? {
      id: `req-${++this.seq}`,
      storeId: input.storeId,
      facebookId: null,
      status: 'PENDING',
      createdAt: NOW,
      updatedAt: NOW,
    };
    row.facebookId = input.facebookId;
    row.status = 'PENDING';
    this.rows.set(input.storeId, row);
    return { row, previousFacebookId };
  }
  async storeLabel() {
    return { name: 'Acme', myshopifyDomain: 'acme.myshopify.com' };
  }
  async userEmail() {
    return 'owner@acme.test';
  }
  /** What the owner does by hand in SQL. */
  ownerSets(storeId: string, status: string) {
    this.rows.get(storeId)!.status = status;
  }
}

class FakeNotifier implements MetaBetaNotifier {
  sent: MetaBetaRequestNotice[] = [];
  fail = false;
  async notifyRequest(notice: MetaBetaRequestNotice) {
    if (this.fail) throw new Error('resend down');
    this.sent.push(notice);
  }
}

function setup(mode: 'manual_beta' | 'self_serve' = 'manual_beta') {
  const repo = new FakeRepository();
  const notifier = new FakeNotifier();
  const service = new MetaBetaAccessService(
    repo as unknown as MetaBetaAccessRepository,
    notifier,
    () => mode,
    () => NOW,
  );
  return { repo, notifier, service };
}
const send = (facebookId = '100012345678901') => ({ facebookId, consent: true });

describe('MetaBetaAccessService (AHM-141)', () => {
  it('starts with no request', async () => {
    const { service } = setup();
    expect(await service.getForStore('s1')).toEqual({ mode: 'manual_beta', request: null });
  });

  it('saves the request and emails the owner the Facebook ID', async () => {
    const { service, notifier } = setup();
    const view = await service.submit('s1', 'u1', send());
    expect(view.request).toMatchObject({ status: 'PENDING', facebookId: '100012345678901' });
    expect(notifier.sent).toHaveLength(1);
    expect(notifier.sent[0]).toMatchObject({
      facebookId: '100012345678901',
      storeDomain: 'acme.myshopify.com',
      requesterEmail: 'owner@acme.test',
    });
  });

  it('extracts the ID from a pasted profile link', async () => {
    const { service, notifier } = setup();
    await service.submit('s1', 'u1', send('https://www.facebook.com/profile.php?id=100012345678901'));
    expect(notifier.sent[0]?.facebookId).toBe('100012345678901');
  });

  it('shows ACCEPTED once the owner sets it in the database', async () => {
    const { service, repo } = setup();
    await service.submit('s1', 'u1', send());
    repo.ownerSets('s1', 'ACCEPTED');
    expect(await service.getForStore('s1')).toMatchObject({ request: { status: 'ACCEPTED' } });
  });

  it('lets a declined merchant submit again', async () => {
    const { service, repo, notifier } = setup();
    await service.submit('s1', 'u1', send());
    repo.ownerSets('s1', 'DECLINED');
    const again = await service.submit('s1', 'u1', send('100099999999999'));
    expect(again.request).toMatchObject({ status: 'PENDING', facebookId: '100099999999999' });
    expect(notifier.sent).toHaveLength(2);
  });

  it('replaces the ID on a pending resubmission and emails again', async () => {
    const { service, repo, notifier } = setup();
    await service.submit('s1', 'u1', send('100000000000001'));
    await service.submit('s1', 'u1', send('100000000000002'));
    expect(repo.rows.size).toBe(1);
    expect(notifier.sent.map((n) => n.facebookId)).toEqual(['100000000000001', '100000000000002']);
  });

  it('lets an accepted merchant switch accounts: back to PENDING, owner told the old ID', async () => {
    const { service, repo, notifier } = setup();
    await service.submit('s1', 'u1', send('100000000000001'));
    repo.ownerSets('s1', 'ACCEPTED');
    const view = await service.submit('s1', 'u1', send('100000000000002'));
    expect(view.request).toMatchObject({ status: 'PENDING', facebookId: '100000000000002' });
    expect(repo.rows.size).toBe(1);
    expect(notifier.sent).toHaveLength(2);
    expect(notifier.sent[1]).toMatchObject({
      facebookId: '100000000000002',
      previousFacebookId: '100000000000001',
    });
  });

  it('rejects a missing consent and anything that is not a Facebook ID', async () => {
    const { service, repo } = setup();
    await expect(service.submit('s1', 'u1', { facebookId: '100012345678901', consent: false })).rejects.toMatchObject({
      code: 'CONSENT_REQUIRED',
    });
    for (const bad of ['owner@acme.test', 'EAAG1234567890abcdefTOKEN==', '12']) {
      await expect(service.submit('s1', 'u1', send(bad))).rejects.toMatchObject({
        code: 'INVALID_FACEBOOK_ID',
      });
    }
    expect(repo.rows.size).toBe(0);
  });

  it('still succeeds when the owner email fails: the row is saved and the merchant sees no error', async () => {
    const { service, repo, notifier } = setup();
    notifier.fail = true;
    const view = await service.submit('s1', 'u1', send());
    expect(view.request).toMatchObject({ status: 'PENDING', facebookId: '100012345678901' });
    expect(repo.rows.get('s1')?.status).toBe('PENDING');
    expect(notifier.sent).toHaveLength(0);
  });

  it('sends the email again when the merchant resubmits after a failure', async () => {
    const { service, notifier } = setup();
    notifier.fail = true;
    await service.submit('s1', 'u1', send());
    notifier.fail = false;
    await service.submit('s1', 'u1', send());
    expect(notifier.sent).toHaveLength(1);
  });

  it('never exposes more than the merchant needs', async () => {
    const { service } = setup();
    const view = await service.submit('s1', 'u1', send());
    expect(Object.keys(view.request!).sort()).toEqual(
      ['facebookId', 'message', 'status', 'submittedAt', 'updatedAt'].sort(),
    );
  });

  it('is closed in self-serve mode, where there is nothing to request', async () => {
    const { service } = setup('self_serve');
    await expect(service.submit('s1', 'u1', send())).rejects.toMatchObject({ code: 'META_BETA_CLOSED' });
  });
});
