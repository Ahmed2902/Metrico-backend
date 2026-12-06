import { z } from 'zod';

import { inventoryDetailQuerySchema, inventoryListQuerySchema, inventoryService, type InventoryService } from '../../inventory/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/**
 * Inventory, read-only (AHM-196). The same service as `GET /v1/stores/:storeId/inventory`, so the API and this tool return
 * the same numbers. Stock is summed over the locations that count; untracked inventory is Unknown, never 0.
 */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };

export const INVENTORY_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'stride_get_inventory',
    title: 'Inventory: stock per variant and per location',
    description:
      'Stock for each product variant: on hand, available (sellable now), committed to open orders and incoming, summed over the Shopify locations that count toward what the store can sell, with the per-location breakdown and the units held at locations that are not counted. A variant Shopify does not track has no stock count: it is Unknown, never 0. Oversold variants (available below zero) are flagged. Pass variantId for one variant with its stock at the end of each store-local day (history). view=locations lists the locations and whether each counts, with the reason (Metrico’s own setting; a location Shopify does not describe and the merchant has not chosen is not counted and is flagged for review). Read-only: Metrico never changes stock in Shopify.',
    inputSchema: {
      type: 'object',
      properties: {
        view: { enum: ['stock', 'locations'], description: 'Defaults to stock.' },
        variantId: { type: 'string', description: 'A Metrico variant id, for one variant with its daily history.' },
        days: { type: 'integer', minimum: 1, maximum: 365, description: 'History length for one variant. Defaults to 30.' },
        page: { type: 'integer', minimum: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        search: { type: 'string', description: 'Product title, variant title or SKU.' },
        state: { enum: ['KNOWN', 'UNTRACKED', 'NO_COUNTED_LOCATION'] },
        sort: { enum: ['title', 'available_asc', 'available_desc', 'onHand_desc'], description: 'available_asc puts the lowest stock first; Unknown stock is last.' },
      },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const input = z
  .object({
    view: z.enum(['stock', 'locations']).optional(),
    variantId: z.string().uuid().optional(),
    days: z.number().int().min(1).max(365).optional(),
    page: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    search: z.string().max(150).optional(),
    state: z.enum(['KNOWN', 'UNTRACKED', 'NO_COUNTED_LOCATION']).optional(),
    sort: z.enum(['title', 'available_asc', 'available_desc', 'onHand_desc']).optional(),
  })
  .strict();
const names = new Set(INVENTORY_MCP_TOOLS.map((t) => t.name));

export class InventoryMcpToolExecutor {
  constructor(private readonly inventory: Pick<InventoryService, 'list' | 'detail' | 'locations'> = inventoryService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'stride_get_inventory') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    const { view, variantId, days, ...rest } = input.parse(raw ?? {});
    if (view === 'locations') return this.inventory.locations(storeId);
    // The same schemas as the REST routes, so both return the same numbers.
    if (variantId) return this.inventory.detail(storeId, variantId, inventoryDetailQuerySchema.parse({ days }));
    return this.inventory.list(storeId, inventoryListQuerySchema.parse(rest));
  }
}
export const inventoryMcpToolExecutor = new InventoryMcpToolExecutor();
