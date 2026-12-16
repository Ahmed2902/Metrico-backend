import { z } from 'zod';

import { cancelledBeforeShippingService, type CancelledBeforeShippingService } from '../../orders/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/** Orders cancelled before shipping, by reason (AHM-308). The same service as `GET /v1/stores/:storeId/orders/cancelled`. Read-only. */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } as const;

export const CANCELLED_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_cancelled_orders',
    title: 'Orders cancelled before shipping',
    description:
      'How many orders were cancelled before they shipped and why: count, share of all orders, change against the previous period, and a split by Shopify’s cancel reason (customer changed mind, out of stock, payment declined, fraud, staff, other, no reason given). Orders cancelled after a fulfilment are not counted. Counts only; no order or customer data. Same in both courier modes. Read-only.',
    inputSchema: {
      type: 'object',
      properties: { days: { type: 'integer', minimum: 1, maximum: 365, description: 'Window length in days. Defaults to 30.' }, from: { ...date, description: 'Start date (store time zone).' }, to: { ...date, description: 'End date (store time zone).' } },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const input = z.object({ days: z.number().int().min(1).max(365).optional(), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).strict();
const names = new Set(CANCELLED_MCP_TOOLS.map((t) => t.name));

export class CancelledMcpToolExecutor {
  constructor(private readonly service: Pick<CancelledBeforeShippingService, 'read'> = cancelledBeforeShippingService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_get_cancelled_orders') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    const query = input.parse(raw ?? {});
    return this.service.read(storeId, { days: query.days ?? 30, from: query.from, to: query.to });
  }
}
export const cancelledMcpToolExecutor = new CancelledMcpToolExecutor();
