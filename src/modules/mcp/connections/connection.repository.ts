import { prisma } from '../../../lib/prisma.js';
import type { ConnectionKey, ConnectionRow, ConnectionUser } from './connection.js';

export class ConnectionRepository {
  /**
   * Active connections on a store: a refresh token that is neither revoked nor expired. First connected is the oldest token
   * the pair ever held (grouped in the database: every refresh adds a row, so the rows are never read one by one).
   */
  async active(storeId: string, userId?: string): Promise<ConnectionRow[]> {
    const now = new Date();
    const where = { storeId, ...(userId ? { userId } : {}) };
    const [live, ever] = await Promise.all([
      prisma.mcpRefreshToken.groupBy({
        by: ['userId', 'clientId'],
        where: { ...where, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        _max: { createdAt: true },
      }),
      prisma.mcpRefreshToken.groupBy({ by: ['userId', 'clientId'], where, _min: { createdAt: true } }),
    ]);
    const first = new Map(ever.map((row) => [`${row.userId}|${row.clientId}`, row._min.createdAt]));
    const scopes = await Promise.all(
      live.map((row) =>
        prisma.mcpRefreshToken.findFirst({
          where: { storeId, userId: row.userId, clientId: row.clientId, revokedAt: null },
          orderBy: { createdAt: 'desc' },
          select: { scopes: true },
        }),
      ),
    );
    return live.map((row, index) => ({
      userId: row.userId,
      clientId: row.clientId,
      firstConnectedAt: first.get(`${row.userId}|${row.clientId}`) ?? row._max.createdAt!,
      lastUsedAt: row._max.createdAt!,
      scopes: scopes[index]?.scopes ?? [],
    }));
  }

  async users(ids: string[]): Promise<Map<string, ConnectionUser>> {
    if (ids.length === 0) return new Map();
    const rows = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } });
    return new Map(rows.map((row) => [row.id, row]));
  }

  async clientNames(clientIds: string[]): Promise<Map<string, string>> {
    if (clientIds.length === 0) return new Map();
    const rows = await prisma.mcpOAuthClient.findMany({ where: { clientId: { in: clientIds } }, select: { clientId: true, clientName: true } });
    return new Map(rows.map((row) => [row.clientId, row.clientName]));
  }

  /**
   * Revokes every refresh token the pair holds on the store, and burns any authorization code it has not yet exchanged, so
   * the client cannot get a new token a moment after the merchant revoked it. Returns how many tokens were revoked.
   */
  async revoke(storeId: string, key: ConnectionKey): Promise<number> {
    const now = new Date();
    return prisma.$transaction(async (tx) => {
      const tokens = await tx.mcpRefreshToken.updateMany({
        where: { storeId, userId: key.userId, clientId: key.clientId, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.mcpAuthorizationCode.updateMany({
        where: { storeId, userId: key.userId, clientId: key.clientId, usedAt: null },
        data: { usedAt: now },
      });
      return tokens.count;
    });
  }
}

export const connectionRepository = new ConnectionRepository();
