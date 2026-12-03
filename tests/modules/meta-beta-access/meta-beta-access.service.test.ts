import { describe, expect, it } from 'vitest';

import { decryptSecret } from '../../../src/modules/integrations/integration.utils.js';
import type { MetaBetaStatus } from '../../../src/modules/meta-beta-access/meta-beta-access.policy.js';
import type {
  MetaBetaAccessRepository,
  RequestRow,
} from '../../../src/modules/meta-beta-access/meta-beta-access.repository.js';
import { MetaBetaAccessService } from '../../../src/modules/meta-beta-access/meta-beta-access.service.js';

const NOW = new Date('2026-12-03T10:00:00Z');

/** In-memory stand-in with the same one-active-request-per-store rule as the database index. */
class FakeRepository {
  rows: RequestRow[] = [];
  audits: Array<{ id: string; from: string | null; to: string; actorKind: string }> = [];
  connected = new Set<string>();
  private seq = 0;

  async latestForStore(storeId: string) {
    return this.rows.filter((r) => r.storeId === storeId).at(-1) ?? null;
  }
  async activeForStore(storeId: string) {
    return (
      this.rows.find(
        (r) => r.storeId === storeId && ['PENDING', 'INVITATION_SENT', 'ACCEPTED'].includes(r.status),
      ) ?? null
    );
  }
  async hasMetaConnection(storeId: string) {
    return this.connected.has(storeId);
  }
  async submit(input: { storeId: string; kind: string; ciphertext: string }) {
    const active = await this.activeForStore(input.storeId);
    if (active?.status === 'ACCEPTED') return 'ALREADY_ACCEPTED' as const;
    if (active) {
      if (active.status !== 'PENDING') {
        this.audits.push({ id: active.id, from: active.status, to: 'PENDING', actorKind: 'MERCHANT' });
      }
      Object.assign(active, {
        status: 'PENDING',
        identifierKind: input.kind,
        identifierCiphertext: input.ciphertext,
      });
      return { row: active, created: false };
    }
    const row: RequestRow = {
      id: `req-${++this.seq}`,
      storeId: input.storeId,
      identifierKind: input.kind,
      identifierCiphertext: input.ciphertext,
      status: 'PENDING',
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.rows.push(row);
    this.audits.push({ id: row.id, from: null, to: 'PENDING', actorKind: 'MERCHANT' });
    return { row, created: true };
  }
  async listByStatus(statuses: readonly MetaBetaStatus[]) {
    return this.rows.filter((r) => (statuses as readonly string[]).includes(r.status));
  }
  async findById(id: string) {
    return this.rows.find((r) => r.id === id) ?? null;
  }
  async transition(input: {
    id: string;
    from: string;
    to: string;
    purgeIdentifier: boolean;
    actorKind: string;
  }) {
    const row = this.rows.find((r) => r.id === input.id && r.status === input.from);
    if (!row) return null;
    row.status = input.to;
    if (input.purgeIdentifier) row.identifierCiphertext = null;
    this.audits.push({ id: row.id, from: input.from, to: input.to, actorKind: input.actorKind });
    return row;
  }
}

function setup(mode: 'manual_beta' | 'self_serve' = 'manual_beta') {
  const repo = new FakeRepository();
  const service = new MetaBetaAccessService(repo as unknown as MetaBetaAccessRepository, () => NOW, () => mode);
  return { repo, service };
}
const consent = { consent: true };

describe('MetaBetaAccessService (AHM-141)', () => {
  it('stores a consented request encrypted and shows the merchant only status', async () => {
    const { repo, service } = setup();
    const view = await service.submit('s1', 'u1', { identifier: 'Jane@Example.com', ...consent });

    expect(view.request?.status).toBe('PENDING');
    expect(view.canConnect).toBe(false);
    expect(JSON.stringify(view)).not.toContain('jane@example.com');
    const stored = repo.rows[0]!.identifierCiphertext!;
    expect(stored).not.toContain('jane');
    expect(decryptSecret(stored)).toBe('jane@example.com');
  });

  it('requires consent and a valid identifier', async () => {
    const { service } = setup();
    await expect(service.submit('s1', 'u1', { identifier: 'jane@example.com', consent: false })).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
    await expect(service.submit('s1', 'u1', { identifier: 'password123', ...consent })).rejects.toMatchObject({ code: 'INVALID_IDENTIFIER' });
  });

  it('keeps one active request per store and re-reviews it when the identifier changes', async () => {
    const { repo, service } = setup();
    await service.submit('s1', 'u1', { identifier: 'a@example.com', ...consent });
    await service.operatorSetStatus('req-1', 'INVITATION_SENT', null, 'op');
    const view = await service.submit('s1', 'u1', { identifier: '99887766', ...consent });

    expect(repo.rows).toHaveLength(1);
    expect(view.request?.status).toBe('PENDING');
    expect(view.request?.identifierKind).toBe('FACEBOOK_USER_ID');
  });

  it('isolates tenants: each store sees only its own request', async () => {
    const { service } = setup();
    await service.submit('s1', 'u1', { identifier: 'a@example.com', ...consent });
    expect((await service.getForStore('s2')).request).toBeNull();
  });

  it('opens OAuth only after the operator records Accepted, and clears the identifier then', async () => {
    const { repo, service } = setup();
    await expect(service.assertMayStartOAuth('s1')).rejects.toMatchObject({ code: 'META_BETA_ACCESS_REQUIRED' });

    await service.submit('s1', 'u1', { identifier: 'a@example.com', ...consent });
    await expect(service.assertMayStartOAuth('s1')).rejects.toMatchObject({ code: 'META_BETA_ACCESS_REQUIRED' });
    await expect(service.operatorSetStatus('req-1', 'ACCEPTED', null, 'op')).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });

    await service.operatorSetStatus('req-1', 'INVITATION_SENT', null, 'op');
    await expect(service.assertMayStartOAuth('s1')).rejects.toBeTruthy();
    await service.operatorSetStatus('req-1', 'ACCEPTED', 'checked dashboard', 'op');

    await expect(service.assertMayStartOAuth('s1')).resolves.toBeUndefined();
    expect((await service.getForStore('s1')).canConnect).toBe(true);
    expect(repo.rows[0]!.identifierCiphertext).toBeNull();
  });

  it('never opens OAuth for declined, withdrawn or expired requests', async () => {
    for (const end of ['DECLINED_BLOCKED', 'EXPIRED'] as const) {
      const { service } = setup();
      await service.submit('s1', 'u1', { identifier: 'a@example.com', ...consent });
      await service.operatorSetStatus('req-1', end, 'internal note', 'op');
      await expect(service.assertMayStartOAuth('s1')).rejects.toBeTruthy();
      const view = await service.getForStore('s1');
      expect(view.canConnect).toBe(false);
      expect(JSON.stringify(view)).not.toContain('internal note');
    }
    const { service } = setup();
    await service.submit('s1', 'u1', { identifier: 'a@example.com', ...consent });
    await service.withdraw('s1', 'u1');
    await expect(service.assertMayStartOAuth('s1')).rejects.toBeTruthy();
  });

  it('lets a store with an existing Meta connection reconnect, and self-serve skip the gate', async () => {
    const { repo, service } = setup();
    repo.connected.add('s1');
    await expect(service.assertMayStartOAuth('s1')).resolves.toBeUndefined();

    const open = setup('self_serve');
    await expect(open.service.assertMayStartOAuth('any')).resolves.toBeUndefined();
    await expect(open.service.submit('any', 'u', { identifier: 'a@example.com', ...consent })).rejects.toMatchObject({ code: 'META_BETA_CLOSED' });
  });

  it('refuses to withdraw after acceptance and to resubmit once accepted', async () => {
    const { service } = setup();
    await service.submit('s1', 'u1', { identifier: 'a@example.com', ...consent });
    await service.operatorSetStatus('req-1', 'INVITATION_SENT', null, 'op');
    await service.operatorSetStatus('req-1', 'ACCEPTED', null, 'op');
    await expect(service.withdraw('s1', 'u1')).rejects.toMatchObject({ code: 'CANNOT_WITHDRAW' });
    await expect(service.submit('s1', 'u1', { identifier: 'b@example.com', ...consent })).rejects.toMatchObject({ code: 'ALREADY_ACCEPTED' });
  });

  it('shows operators the decrypted identifier and the manual Tester instructions', async () => {
    const { service } = setup();
    await service.submit('s1', 'u1', { identifier: 'a@example.com', ...consent });
    const queue = await service.operatorQueue();
    expect(queue.requests[0]).toMatchObject({ storeId: 's1', identifier: 'a@example.com', status: 'PENDING' });
    expect(queue.instructions.join(' ')).toMatch(/Tester/);
    expect(queue.instructions.join(' ')).toMatch(/Meta App Dashboard/);
  });

  it('records a status-only audit trail that never holds the identifier', async () => {
    const { repo, service } = setup();
    await service.submit('s1', 'u1', { identifier: 'a@example.com', ...consent });
    await service.operatorSetStatus('req-1', 'INVITATION_SENT', 'internal', 'op');
    expect(repo.audits.map((a) => `${a.actorKind}:${a.from ?? '-'}>${a.to}`)).toEqual([
      'MERCHANT:->PENDING',
      'OPERATOR:PENDING>INVITATION_SENT',
    ]);
    expect(JSON.stringify(repo.audits)).not.toContain('a@example.com');
  });
});
