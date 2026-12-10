/**
 * AI connections (AHM-224, 10.3). Pure rules for the list a merchant sees and the revoke they can do.
 *
 * One connection is one person using one AI client on one store: every refresh token that person's client holds for the store
 * (each refresh replaces the token, so there is a chain of them) is one connection, and revoking it revokes the whole chain.
 * Access tokens already issued keep working until they expire, at most 15 minutes later; a revoked connection can never get
 * another one.
 */
import type { StoreRoleClaim } from '../../../types/auth.js';
import { can } from '../../stores/index.js';

export type ConnectionRole = StoreRoleClaim;

export interface ConnectionActor {
  userId: string;
  role: ConnectionRole;
}

export interface ConnectionKey {
  userId: string;
  clientId: string;
}

/** Access tokens live this long, so a revoke is complete within this many minutes. */
export const ACCESS_TOKEN_MINUTES = 15;

export function isManager(role: ConnectionRole) {
  return can(role, 'manageAiConnections');
}

/** Owners and admins see every connection on the store; members see their own. */
export function canSee(actor: ConnectionActor, connection: ConnectionKey) {
  return isManager(actor.role) || connection.userId === actor.userId;
}

/** Owners and admins may revoke anyone's connection, a member only their own. */
export function canRevoke(actor: ConnectionActor, connection: ConnectionKey) {
  return canSee(actor, connection);
}

/** The id the API shows. It carries no secret: it only names the person and the client. */
export function encodeConnectionId(key: ConnectionKey): string {
  return Buffer.from(`${key.userId}\n${key.clientId}`, 'utf8').toString('base64url');
}

export function decodeConnectionId(id: string): ConnectionKey | null {
  if (!/^[A-Za-z0-9_-]{8,1024}$/.test(id)) return null;
  const [userId, ...rest] = Buffer.from(id, 'base64url').toString('utf8').split('\n');
  const clientId = rest.join('\n');
  if (!userId || !clientId) return null;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) return null;
  return { userId, clientId };
}

export interface ConnectionRow {
  userId: string;
  clientId: string;
  firstConnectedAt: Date;
  lastUsedAt: Date;
  scopes: string[];
}
export interface ConnectionUser {
  id: string;
  name: string | null;
  email: string;
}

export interface Connection {
  id: string;
  clientName: string;
  user: { id: string; name: string | null; email: string };
  isYou: boolean;
  firstConnectedAt: string;
  /** When the client last signed in or renewed its access (a client renews about every 15 minutes while it is in use). */
  lastUsedAt: string;
  scopes: string[];
  canRevoke: boolean;
}

export function toConnections(
  actor: ConnectionActor,
  rows: readonly ConnectionRow[],
  users: ReadonlyMap<string, ConnectionUser>,
  clientNames: ReadonlyMap<string, string>,
): Connection[] {
  return rows
    .filter((row) => canSee(actor, row))
    .map((row) => {
      const user = users.get(row.userId);
      return {
        id: encodeConnectionId(row),
        clientName: clientNames.get(row.clientId) ?? 'AI client',
        user: { id: row.userId, name: user?.name ?? null, email: user?.email ?? '' },
        isYou: row.userId === actor.userId,
        firstConnectedAt: row.firstConnectedAt.toISOString(),
        lastUsedAt: row.lastUsedAt.toISOString(),
        scopes: row.scopes,
        canRevoke: canRevoke(actor, row),
      };
    })
    .sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
}
