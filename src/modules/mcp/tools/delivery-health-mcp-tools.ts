import { z } from 'zod';

import { deliveryHealthService, type DeliveryHealthService } from '../../delivery-health/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/**
 * Event delivery health for the connected AI (AHM-235). The same service as `GET /v1/stores/:storeId/event-delivery`,
 * so the API and this tool return the same numbers. Read-only; no identifier or order is ever returned.
 */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };

export const DELIVERY_HEALTH_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_event_delivery',
    title: 'Event delivery health per ad platform',
    description:
      'Check whether the purchase signal reached Meta, TikTok and Google Ads (Beta) before blaming the ads. For a period (default last 7 days, compared with the 7 before), per platform: purchase events accepted, failed (with reason codes), still waiting, skipped and late (more than 24 hours after the event), daily series by event type, the gap between Shopify orders and purchases the platform acknowledged (with failed and never-queued orders separated from ones deliberately excluded), and the share of delivered events that carried each kind of identifier (no identifier values). Platform match quality and duplicate counts are Unknown because Metrico does not read them. Delivery is not attribution: a platform acknowledging a purchase does not prove it credited an ad. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 90, description: 'Window in days ending today. Defaults to 7.' },
        from: { type: 'string', description: 'YYYY-MM-DD, with to.' },
        to: { type: 'string', description: 'YYYY-MM-DD, with from.' },
        provider: { enum: ['ALL', 'META', 'TIKTOK', 'GOOGLE_ADS'], description: 'Defaults to ALL.' },
        compare: { type: 'boolean', description: 'Also read the period right before. Defaults to true.' },
      },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const input = z
  .object({
    days: z.number().int().min(1).max(90).optional(),
    from: z.string().optional(),
    to: z.string().optional(),
    provider: z.enum(['ALL', 'META', 'TIKTOK', 'GOOGLE_ADS']).optional(),
    compare: z.boolean().optional(),
  })
  .strict();
const names = new Set(DELIVERY_HEALTH_MCP_TOOLS.map((t) => t.name));

export class DeliveryHealthMcpToolExecutor {
  constructor(private readonly health: Pick<DeliveryHealthService, 'read'> = deliveryHealthService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_get_event_delivery') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    const { compare, ...rest } = input.parse(raw ?? {});
    // The same query schema as the REST route, so both return the same numbers.
    return this.health.read(storeId, { ...rest, ...(compare === undefined ? {} : { compare: compare ? 'true' : 'false' }) });
  }
}
export const deliveryHealthMcpToolExecutor = new DeliveryHealthMcpToolExecutor();
