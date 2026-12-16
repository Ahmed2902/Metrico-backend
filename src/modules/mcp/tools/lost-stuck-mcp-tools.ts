import { z } from 'zod';

import { lostStuckService, returnsService, rightNowService, type LostStuckService, type ReturnsService, type RightNowService } from '../../shipments/index.js';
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
  {
    name: 'metrico_get_right_now',
    title: 'Parcels right now',
    description:
      'The Delivery “Right now” board (AHM-312): open parcels grouped into waiting on you (courier exception), out for delivery, in transit, not picked up yet and coming back, each with a count, the oldest parcel in days and the cash still to collect. Without a connected courier it says so and gives only what Shopify knows (unfulfilled and partly fulfilled orders), never delivery proof. Read-only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema,
    annotations,
  },
  {
    name: 'metrico_get_returns',
    title: 'Why parcels come back',
    description:
      'Why parcels come back (AHM-311): return rate against the previous period, the reasons (read from the courier’s own wording, grouped by who caused it), what returns cost (null/Unknown unless every return has both the send and the return fee) and the areas that return more than the store average (areas with too few parcels are hidden). Needs a connected courier. Built against mocked courier data until Bosta is verified. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 365, description: 'Window length in days. Defaults to 30.' },
        from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Start date (store time zone).' },
        to: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'End date (store time zone).' },
      },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const input = z.object({ page: z.number().int().min(1).optional(), limit: z.number().int().min(1).max(200).optional() }).strict();
const returnsInput = z.object({ days: z.number().int().min(1).max(365).optional(), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).strict();
const names = new Set(LOST_STUCK_MCP_TOOLS.map((t) => t.name));

export class LostStuckMcpToolExecutor {
  constructor(
    private readonly lostStuck: Pick<LostStuckService, 'read'> = lostStuckService,
    private readonly rightNow: Pick<RightNowService, 'read'> = rightNowService,
    private readonly returns: Pick<ReturnsService, 'read'> = returnsService,
  ) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name === 'metrico_get_right_now') return this.rightNow.read(storeId);
    if (name === 'metrico_get_returns') {
      const query = returnsInput.parse(raw ?? {});
      return this.returns.read(storeId, { days: query.days ?? 30, from: query.from, to: query.to });
    }
    if (name !== 'metrico_get_lost_stuck') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    const { page, limit } = input.parse(raw ?? {});
    return this.lostStuck.read(storeId, page, limit);
  }
}
export const lostStuckMcpToolExecutor = new LostStuckMcpToolExecutor();
