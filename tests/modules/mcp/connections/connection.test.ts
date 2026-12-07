import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../../src/errors/app-error.js';
import {
  canRevoke,
  canSee,
  decodeConnectionId,
  encodeConnectionId,
  toConnections,
} from '../../../../src/modules/mcp/connections/connection.js';
import { ConnectionService } from '../../../../src/modules/mcp/connections/connection.service.js';

const ann = '11111111-1111-4111-8111-111111111111';
const bob = '22222222-2222-4222-8222-222222222222';
const claude = 'urn:stride:mcp:client:claude';
const cursor = 'https://cursor.example/client.json';

describe('connection ids', () => {
  it('round-trips the person and the client, including a client id that is a URL', () => {
    for (const clientId of [claude, cursor]) {
      expect(decodeConnectionId(encodeConnectionId({ userId: ann, clientId }))).toEqual({ userId: ann, clientId });
    }
  });
  it('rejects ids that are not ours', () => {
    expect(decodeConnectionId('short')).toBeNull();
    expect(decodeConnectionId('!!!!!!!!!!!!')).toBeNull();
    expect(decodeConnectionId(Buffer.from('not-a-uuid\nclient').toString('base64url'))).toBeNull();
    expect(decodeConnectionId(Buffer.from(`${ann}\n`).toString('base64url'))).toBeNull();
  });
});

describe('who sees and revokes what', () => {
  it('owners and admins act on anyone, a member only on their own', () => {
    for (const role of ['OWNER', 'ADMIN'] as const) {
      expect(canSee({ userId: ann, role }, { userId: bob, clientId: claude })).toBe(true);
      expect(canRevoke({ userId: ann, role }, { userId: bob, clientId: claude })).toBe(true);
    }
    expect(canSee({ userId: ann, role: 'ANALYST' }, { userId: ann, clientId: claude })).toBe(true);
    expect(canSee({ userId: ann, role: 'ANALYST' }, { userId: bob, clientId: claude })).toBe(false);
    expect(canRevoke({ userId: ann, role: 'ANALYST' }, { userId: bob, clientId: claude })).toBe(false);
  });
});

describe('toConnections', () => {
  const rows = [
    { userId: ann, clientId: claude, firstConnectedAt: new Date('2026-12-01T00:00:00Z'), lastUsedAt: new Date('2026-12-05T10:00:00Z'), scopes: ['mcp:read'] },
    { userId: bob, clientId: cursor, firstConnectedAt: new Date('2026-12-02T00:00:00Z'), lastUsedAt: new Date('2026-12-06T10:00:00Z'), scopes: ['mcp:read', 'offline_access'] },
  ];
  const users = new Map([[ann, { id: ann, name: 'Ann', email: 'ann@x.test' }], [bob, { id: bob, name: null, email: 'bob@x.test' }]]);
  const names = new Map([[claude, 'Claude']]);

  it('names the client, the person, marks yours, and lists the most recently used first', () => {
    const list = toConnections({ userId: ann, role: 'OWNER' }, rows, users, names);
    expect(list.map((c) => c.clientName)).toEqual(['AI client', 'Claude']);
    expect(list[1]).toMatchObject({ isYou: true, user: { name: 'Ann' }, canRevoke: true });
    expect(list[0]).toMatchObject({ isYou: false, user: { name: null, email: 'bob@x.test' } });
  });
  it('a member never gets another member’s row', () => {
    const list = toConnections({ userId: ann, role: 'ANALYST' }, rows, users, names);
    expect(list).toHaveLength(1);
    expect(list[0]!.isYou).toBe(true);
  });
});

describe('ConnectionService', () => {
  const repository = () => ({
    active: vi.fn(async () => [
      { userId: ann, clientId: claude, firstConnectedAt: new Date('2026-12-01T00:00:00Z'), lastUsedAt: new Date('2026-12-05T00:00:00Z'), scopes: ['mcp:read'] },
    ]),
    users: vi.fn(async () => new Map([[ann, { id: ann, name: 'Ann', email: 'a@x.test' }]])),
    clientNames: vi.fn(async () => new Map([[claude, 'Claude']])),
    revoke: vi.fn(async () => 3),
  });
  const allowed = { requireEntitlement: vi.fn(async () => ({})) };

  it('returns the connections, the five guides filled with the real address, and the plan access', async () => {
    const service = new ConnectionService(repository() as never, allowed, () => 'https://api.metrico.test/mcp');
    const result = await service.overview('s1', { userId: ann, role: 'OWNER' });
    expect(result.mcpUrl).toBe('https://api.metrico.test/mcp');
    expect(result.access).toEqual({ allowed: true });
    expect(result.guides).toHaveLength(5);
    expect(JSON.stringify(result.guides)).toContain('https://api.metrico.test/mcp');
    expect(JSON.stringify(result.guides)).not.toContain('{{MCP_URL}}');
    expect(result.connections).toHaveLength(1);
    expect(result.scope).toBe('STORE');
  });

  it('a member’s list is read for their own user only', async () => {
    const repo = repository();
    const service = new ConnectionService(repo as never, allowed, () => 'u');
    const result = await service.overview('s1', { userId: ann, role: 'ANALYST' });
    expect(repo.active).toHaveBeenCalledWith('s1', ann);
    expect(result.scope).toBe('OWN');
  });

  it('says why when the plan has no AI connections, instead of failing the page', async () => {
    const blocked = { requireEntitlement: vi.fn(async () => { throw new AppError('This feature requires the Pro plan.', 403, 'PLAN_UPGRADE_REQUIRED'); }) };
    const service = new ConnectionService(repository() as never, blocked, () => 'u');
    const result = await service.overview('s1', { userId: ann, role: 'OWNER' });
    expect(result.access).toEqual({ allowed: false, code: 'PLAN_UPGRADE_REQUIRED', message: 'This feature requires the Pro plan.' });
    expect(result.guides).toHaveLength(5);
  });

  it('does not hide a server failure as a plan message', async () => {
    const broken = { requireEntitlement: vi.fn(async () => { throw new Error('db down'); }) };
    const service = new ConnectionService(repository() as never, broken, () => 'u');
    await expect(service.overview('s1', { userId: ann, role: 'OWNER' })).rejects.toThrow('db down');
  });

  it('revokes for the store, and tells how long existing access can last', async () => {
    const repo = repository();
    const service = new ConnectionService(repo as never, allowed, () => 'u');
    const id = encodeConnectionId({ userId: bob, clientId: claude });
    await expect(service.revoke('s1', { userId: ann, role: 'ADMIN' }, id)).resolves.toEqual({ revoked: true, accessEndsWithinMinutes: 15 });
    expect(repo.revoke).toHaveBeenCalledWith('s1', { userId: bob, clientId: claude });
  });

  it('a member cannot revoke another member’s connection, and cannot tell it exists', async () => {
    const repo = repository();
    const service = new ConnectionService(repo as never, allowed, () => 'u');
    const id = encodeConnectionId({ userId: bob, clientId: claude });
    await expect(service.revoke('s1', { userId: ann, role: 'ANALYST' }, id)).rejects.toMatchObject({ statusCode: 404 });
    expect(repo.revoke).not.toHaveBeenCalled();
  });

  it('404s for a garbage id and for a connection that is not active', async () => {
    const repo = repository();
    repo.revoke.mockResolvedValueOnce(0);
    const service = new ConnectionService(repo as never, allowed, () => 'u');
    await expect(service.revoke('s1', { userId: ann, role: 'OWNER' }, 'garbage-id!!')).rejects.toMatchObject({ statusCode: 404 });
    const id = encodeConnectionId({ userId: ann, clientId: claude });
    await expect(service.revoke('s1', { userId: ann, role: 'OWNER' }, id)).rejects.toMatchObject({ code: 'AI_CONNECTION_NOT_FOUND' });
  });
});
