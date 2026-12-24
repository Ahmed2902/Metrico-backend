import { priceChangesQuerySchema, priceChangesService, type PriceChangesService } from '../../business-performance/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/** Price change results for the connected AI. The same service as `GET /v1/stores/:storeId/business-performance/price-changes`. Read-only. */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };

export const PRICE_CHANGES_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_price_changes',
    title: 'Price change results',
    description:
      'What sales and profit did after each product price change: old and new price, units and profit per day before and after over the same number of complete store days (up to 28), and a verdict (BETTER, WORSE, NO_CLEAR_CHANGE, TOO_EARLY, NOT_ENOUGH_SALES or COST_UNKNOWN). alsoChanged lists what else moved in those days (ad spend, stock-outs, discounts, another price change, store demand). It shows what happened after the change, never that the price caused it: say it that way. source SHOPIFY was recorded when Shopify changed; ORDERS was read from what older online orders were charged. Metrico never changes a price. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 7, maximum: 365, description: 'Price changes made in the last this many days (default 90).' },
        productId: { type: 'string', format: 'uuid', description: 'Only this product (id from metrico_search).' },
        page: { type: 'integer', minimum: 1, description: 'Page number (default 1).' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Changes per page (default 20).' },
      },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const names = new Set(PRICE_CHANGES_MCP_TOOLS.map((t) => t.name));

export class PriceChangesMcpToolExecutor {
  constructor(private readonly service: Pick<PriceChangesService, 'read'> = priceChangesService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_get_price_changes') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    return this.service.read(storeId, priceChangesQuerySchema.parse(raw ?? {}));
  }
}
export const priceChangesMcpToolExecutor = new PriceChangesMcpToolExecutor();
