import { z } from 'zod';

import { lostStuckService, type LostStuckService } from '../../shipments/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/**
 * Lost and stuck parcels for the connected AI (AHM-293). The same service as `GET /v1/stores/:storeId/shipments/lost-stuck`, so the
 * API and this tool return the same numbers. Read-only: Metrico never files a courier claim.
 */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };

export const LOST_STUCK_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_lost_stuck',
    title: 'Lost and stuck parcels',
    description:
      'List parcels that are lost or damaged (the courier’s own status says so) or stuck in one status longer than that status allows, with order, tracking number, courier status, days stuck, cash on delivery, product cost, the amount at stake (product cost plus cash to collect) and the last courier event. Totals give the parcel count and the amount at stake; the amount is null (Unknown) whenever a product cost is Unknown, never 0, and the known part is given apart. Needs a connected courier: without one the answer says to connect a courier. Built against mocked courier data until a Bosta account confirms the status wording. Read-only: Metrico never files the claim.',
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'integer', minimum: 1, description: 'Defaults to 1.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Rows per page. Defaults to 50.' },
      },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const input = z.object({ page: z.number().int().min(1).optional(), limit: z.number().int().min(1).max(200).optional() }).strict();
const names = new Set(LOST_STUCK_MCP_TOOLS.map((t) => t.name));

export class LostStuckMcpToolExecutor {
  constructor(private readonly lostStuck: Pick<LostStuckService, 'read'> = lostStuckService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_get_lost_stuck') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    const { page, limit } = input.parse(raw ?? {});
    return this.lostStuck.read(storeId, page, limit);
  }
}
export const lostStuckMcpToolExecutor = new LostStuckMcpToolExecutor();
