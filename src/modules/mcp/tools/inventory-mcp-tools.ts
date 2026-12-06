import { z } from 'zod';

import { demandListQuerySchema, demandService, inventoryDetailQuerySchema, inventoryListQuerySchema, inventoryService, planningService, type DemandListQuery, type DemandService, type InventoryService, type PlanningService } from '../../inventory/index.js';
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
    title: 'Inventory: stock, demand and velocity per variant',
    description:
      'Stock for each product variant: on hand, available (sellable now), committed to open orders and incoming, summed over the Shopify locations that count toward what the store can sell, with the per-location breakdown and the units held at locations that are not counted. A variant Shopify does not track has no stock count: it is Unknown, never 0. Oversold variants (available below zero) are flagged. Pass variantId for one variant with its stock at the end of each store-local day (history). view=demand gives units ordered over the last 7, 28 and 90 complete days per variant (cancelled and test orders left out; refunded units, and refused units where a courier is connected, shown next to it, not subtracted), and velocity: units per day over the days the variant could be bought, with out-of-stock days left out so a stock-out does not look like low demand (partial or Unknown, with the reason, where stock history is incomplete). It also attaches the merchant’s own seasonality calendar as context; there is no automatic seasonal model. With variantId it adds the daily series. view=planning gives the merchant’s restock settings: default lead time (days), safety buffer (days of cover) and supplier, with overrides per product or variant; with variantId it gives the values that apply to that variant and whether each comes from the variant, its product or the store default, and says when the merchant has not yet set their own (then they are Metrico starting values, not the merchant’s supplier terms). view=locations lists the locations and whether each counts, with the reason (Metrico’s own setting; a location Shopify does not describe and the merchant has not chosen is not counted and is flagged for review). Read-only: Metrico never changes stock in Shopify.',
    inputSchema: {
      type: 'object',
      properties: {
        view: { enum: ['stock', 'demand', 'planning', 'locations'], description: 'Defaults to stock.' },
        variantId: { type: 'string', description: 'A Metrico variant id, for one variant with its daily history.' },
        days: { type: 'integer', minimum: 1, maximum: 365, description: 'History length for one variant. Defaults to 30.' },
        page: { type: 'integer', minimum: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        search: { type: 'string', description: 'Product title, variant title or SKU.' },
        state: { enum: ['KNOWN', 'UNTRACKED', 'NO_COUNTED_LOCATION'] },
        sort: { enum: ['title', 'available_asc', 'available_desc', 'onHand_desc', 'units28_desc', 'units90_desc'], description: 'For stock: available_asc puts the lowest stock first; Unknown stock is last. For demand: units28_desc (default) or units90_desc.' },
        includeNoDemand: { type: 'boolean', description: 'For demand: include variants with no orders in the last 90 days.' },
      },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const input = z
  .object({
    view: z.enum(['stock', 'demand', 'planning', 'locations']).optional(),
    variantId: z.string().uuid().optional(),
    days: z.number().int().min(1).max(365).optional(),
    page: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    search: z.string().max(150).optional(),
    state: z.enum(['KNOWN', 'UNTRACKED', 'NO_COUNTED_LOCATION']).optional(),
    sort: z.enum(['title', 'available_asc', 'available_desc', 'onHand_desc', 'units28_desc', 'units90_desc']).optional(),
    includeNoDemand: z.boolean().optional(),
  })
  .strict();
const names = new Set(INVENTORY_MCP_TOOLS.map((t) => t.name));

export class InventoryMcpToolExecutor {
  constructor(
    private readonly inventory: Pick<InventoryService, 'list' | 'detail' | 'locations'> = inventoryService,
    private readonly demand: Pick<DemandService, 'list' | 'detail'> = demandService,
    private readonly planning: Pick<PlanningService, 'settings' | 'resolve'> = planningService,
  ) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'stride_get_inventory') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    const { view, variantId, days, includeNoDemand, ...rest } = input.parse(raw ?? {});
    if (view === 'locations') return this.inventory.locations(storeId);
    if (view === 'planning') return variantId ? this.planning.resolve(storeId, variantId) : this.planning.settings(storeId);
    if (view === 'demand') {
      if (variantId) return this.demand.detail(storeId, variantId);
      // Validated here and again in the service, so a bad sort or limit fails the same way as on the REST route.
      const query = { ...rest, ...(includeNoDemand === undefined ? {} : { includeNoDemand: String(includeNoDemand) }) };
      demandListQuerySchema.parse(query);
      return this.demand.list(storeId, query as DemandListQuery);
    }
    // The same schemas as the REST routes, so both return the same numbers.
    if (variantId) return this.inventory.detail(storeId, variantId, inventoryDetailQuerySchema.parse({ days }));
    return this.inventory.list(storeId, inventoryListQuerySchema.parse(rest));
  }
}
export const inventoryMcpToolExecutor = new InventoryMcpToolExecutor();
