import { AppError } from '../../../errors/app-error.js';
import { billingService } from '../../billing/index.js';
import { CLIENT_GUIDES, guideWithUrl } from '../clients/client-guides.js';
import { mcpResource } from '../oauth/mcp-oauth.utils.js';
import { ACCESS_TOKEN_MINUTES, decodeConnectionId, isManager, toConnections, canRevoke, type ConnectionActor } from './connection.js';
import { connectionRepository, type ConnectionRepository } from './connection.repository.js';

export interface McpAccess {
  allowed: boolean;
  code?: string;
  message?: string;
}

export class ConnectionService {
  constructor(
    private readonly repository: ConnectionRepository = connectionRepository,
    private readonly entitlement: { requireEntitlement(storeId: string, name: 'READ_ONLY_MCP'): Promise<unknown> } = billingService,
    private readonly mcpUrl: () => string = mcpResource,
  ) {}

  /** Whether the plan includes AI connections. Never throws: the page shows the reason instead of an error. */
  async access(storeId: string): Promise<McpAccess> {
    try {
      await this.entitlement.requireEntitlement(storeId, 'READ_ONLY_MCP');
      return { allowed: true };
    } catch (error) {
      if (error instanceof AppError && error.statusCode < 500) {
        return { allowed: false, code: error.code, message: error.message };
      }
      throw error;
    }
  }

  async overview(storeId: string, actor: ConnectionActor) {
    const [access, rows] = await Promise.all([
      this.access(storeId),
      this.repository.active(storeId, isManager(actor.role) ? undefined : actor.userId),
    ]);
    const [users, clientNames] = await Promise.all([
      this.repository.users([...new Set(rows.map((row) => row.userId))]),
      this.repository.clientNames([...new Set(rows.map((row) => row.clientId))]),
    ]);
    const mcpUrl = this.mcpUrl();
    return {
      mcpUrl,
      access,
      scope: isManager(actor.role) ? ('STORE' as const) : ('OWN' as const),
      connections: toConnections(actor, rows, users, clientNames),
      guides: CLIENT_GUIDES.map((guide) => guideWithUrl(guide, mcpUrl)),
      revokeNote: `A revoked client cannot renew its access. Access it already holds stops within ${ACCESS_TOKEN_MINUTES} minutes.`,
    };
  }

  async revoke(storeId: string, actor: ConnectionActor, id: string) {
    const key = decodeConnectionId(id);
    // Someone else's connection looks the same as one that does not exist.
    if (!key || !canRevoke(actor, key)) throw new AppError('Connection not found', 404, 'AI_CONNECTION_NOT_FOUND');
    const revoked = await this.repository.revoke(storeId, key);
    if (revoked === 0) throw new AppError('Connection not found', 404, 'AI_CONNECTION_NOT_FOUND');
    return { revoked: true as const, accessEndsWithinMinutes: ACCESS_TOKEN_MINUTES };
  }
}

export const connectionService = new ConnectionService();
