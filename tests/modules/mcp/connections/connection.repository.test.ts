import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../../src/lib/prisma.js';
import { connectionRepository } from '../../../../src/modules/mcp/connections/connection.repository.js';
import { McpOAuthRepository } from '../../../../src/modules/mcp/oauth/mcp-oauth.repository.js';
import { McpOAuthService } from '../../../../src/modules/mcp/oauth/mcp-oauth.service.js';
import { mcpResource, opaqueToken, tokenHash } from '../../../../src/modules/mcp/oauth/mcp-oauth.utils.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];

describeDatabase('AI connections (database)', () => {
  afterEach(async () => {
    await prisma.mcpRefreshToken.deleteMany({ where: { storeId: { in: storeIds } } });
    await prisma.mcpAuthorizationCode.deleteMany({ where: { storeId: { in: storeIds } } });
    storeIds.length = 0;
  });

  const repo = new McpOAuthRepository();
  // Membership is a different table; the grant behaviour under test does not depend on it.
  repo.hasStoreAccess = (async () => ({ role: 'OWNER' })) as never;
  const service = new McpOAuthService(repo);

  async function grant(storeId: string, userId: string, clientId: string) {
    const token = opaqueToken();
    await repo.createRefreshToken({ tokenHash: tokenHash(token), userId, storeId, clientId, scopes: ['mcp:read'], resource: mcpResource(), expiresAt: null });
    return token;
  }
  const fresh = () => {
    const storeId = randomUUID();
    storeIds.push(storeId);
    return { storeId, ann: randomUUID(), bob: randomUUID() };
  };

  it('lists one connection per person and client, with the first and the latest use', async () => {
    const { storeId, ann, bob } = fresh();
    const clientId = `urn:test:${randomUUID()}`;
    const first = await grant(storeId, ann, clientId);
    await service.refresh({ refreshToken: first, clientId }); // a refresh adds a row and revokes the old one
    await grant(storeId, bob, clientId);

    const all = await connectionRepository.active(storeId);
    expect(all).toHaveLength(2);
    const annRow = all.find((row) => row.userId === ann)!;
    expect(annRow.lastUsedAt.getTime()).toBeGreaterThanOrEqual(annRow.firstConnectedAt.getTime());
    expect(await connectionRepository.active(storeId, bob)).toHaveLength(1);
  });

  it('a revoked connection can no longer refresh, even with its newest token', async () => {
    const { storeId, ann } = fresh();
    const clientId = `urn:test:${randomUUID()}`;
    const token = await grant(storeId, ann, clientId);
    const renewed = await service.refresh({ refreshToken: token, clientId });
    expect(renewed.refresh_token).toBeDefined();

    expect(await connectionRepository.revoke(storeId, { userId: ann, clientId })).toBeGreaterThan(0);

    await expect(service.refresh({ refreshToken: renewed.refresh_token!, clientId })).rejects.toMatchObject({ code: 'MCP_INVALID_GRANT' });
    expect(await connectionRepository.active(storeId)).toEqual([]);
  });

  it('revoking one person’s client leaves everyone else’s connected', async () => {
    const { storeId, ann, bob } = fresh();
    const clientId = `urn:test:${randomUUID()}`;
    await grant(storeId, ann, clientId);
    const bobToken = await grant(storeId, bob, clientId);
    await connectionRepository.revoke(storeId, { userId: ann, clientId });
    expect((await connectionRepository.active(storeId)).map((row) => row.userId)).toEqual([bob]);
    await expect(service.refresh({ refreshToken: bobToken, clientId })).resolves.toBeDefined();
  });

  it('does not revoke the same person’s connection on another store', async () => {
    const one = fresh();
    const other = fresh();
    const clientId = `urn:test:${randomUUID()}`;
    await grant(one.storeId, one.ann, clientId);
    await grant(other.storeId, one.ann, clientId);
    await connectionRepository.revoke(one.storeId, { userId: one.ann, clientId });
    expect(await connectionRepository.active(one.storeId)).toEqual([]);
    expect(await connectionRepository.active(other.storeId)).toHaveLength(1);
  });

  it('burns an authorization code that was approved but not yet exchanged', async () => {
    const { storeId, ann } = fresh();
    const clientId = `urn:test:${randomUUID()}`;
    const codeHash = tokenHash(opaqueToken());
    await repo.createAuthorizationCode({ codeHash, userId: ann, storeId, clientId, redirectUri: 'https://c.example/cb', scopes: ['mcp:read'], resource: mcpResource(), codeChallenge: 'x', expiresAt: new Date(Date.now() + 60_000) });
    await grant(storeId, ann, clientId);
    await connectionRepository.revoke(storeId, { userId: ann, clientId });
    expect(await repo.consumeAuthorizationCode(codeHash)).toBeNull();
  });

  it('revoking a connection that is not there changes nothing and says zero', async () => {
    const { storeId, ann } = fresh();
    expect(await connectionRepository.revoke(storeId, { userId: ann, clientId: 'urn:test:none' })).toBe(0);
  });
});
