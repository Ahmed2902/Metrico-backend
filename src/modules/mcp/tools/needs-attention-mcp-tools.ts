import { z } from 'zod';

import { needsAttentionService, type NeedsAttentionService } from '../../orders/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/** Home's "Needs attention" checks for the connected AI (AHM-314). The same service as `GET /v1/stores/:storeId/orders/needs-attention`. Read-only. */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };

export const NEEDS_ATTENTION_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_needs_attention',
    title: 'Orders that need attention',
    description:
      'Operational problems on Home: open orders not fulfilled after the merchant’s set number of hours (Brain goals, default 24), with the count, the oldest age, up to 10 order numbers (never buyer details) and a link that opens the list in Shopify admin. A check that cannot be answered (Shopify’s risk analysis is not synced yet) says so instead of reporting zero. Metrico never fulfils or cancels an order. Read-only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema,
    annotations,
  },
] as const;

const names = new Set(NEEDS_ATTENTION_MCP_TOOLS.map((t) => t.name));

export class NeedsAttentionMcpToolExecutor {
  constructor(private readonly service: Pick<NeedsAttentionService, 'read'> = needsAttentionService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_get_needs_attention') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    z.object({}).strict().parse(raw ?? {});
    return this.service.read(storeId);
  }
}
export const needsAttentionMcpToolExecutor = new NeedsAttentionMcpToolExecutor();
