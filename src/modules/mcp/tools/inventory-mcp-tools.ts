import { z } from 'zod';

import { demandListQuerySchema, demandService, inventoryDetailQuerySchema, inventoryListQuerySchema, inventoryService, forecastListQuerySchema, forecastService, valuationQuerySchema, valuationService, planningService, type DemandListQuery, type DemandService, type ForecastListQuery, type ForecastService, type InventoryService, type PlanningService, type ValuationQuery, type ValuationService } from '../../inventory/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/**
 * Inventory, read-only (AHM-196). The same service as `GET /v1/stores/:storeId/inventory`, so the API and this tool return
 * the same numbers. Stock is summed over the locations that count; untracked inventory is Unknown, never 0.
 */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };

export const INVENTORY_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_inventory',
    title: 'Inventory: stock, demand and velocity per variant',
    description:
      'Stock for each product variant: on hand, available (sellable now), committed to open orders and incoming, summed over the Shopify locations that count toward what the store can sell, with the per-location breakdown and the units held at locations that are not counted. A variant Shopify does not track has no stock count: it is Unknown, never 0. Oversold variants (available below zero) are flagged. Pass variantId for one variant with its stock at the end of each store-local day (history). view=demand gives units ordered over the last 7, 28 and 90 complete days per variant (cancelled and test orders left out; refunded units, and refused units where a courier is connected, shown next to it, not subtracted), and velocity: units per day over the days the variant could be bought, with out-of-stock days left out so a stock-out does not look like low demand (partial or Unknown, with the reason, where stock history is incomplete). It also attaches the merchant’s own seasonality calendar as context; there is no automatic seasonal model. With variantId it adds the daily series. view=forecast gives, for each variant, days of cover (available stock divided by units per day over the last 28 days it could be bought), the expected stock-out date, the reorder point (units per day times lead time plus safety buffer), the suggested reorder date and a status (REORDER_NOW, REORDER_SOON, OK), with confidence and the reasons for it. Incoming units Shopify reports are counted in the reorder decision, not in the stock-out date. A variant with untracked or unknown stock, fewer than 14 days of history or no sales has no forecast and says why; it is never 0. Filter with status, sort with sort (urgency by default); with variantId it adds the stored daily trend. view=valuation gives the money held in stock: available units times the unit cost from the cost model (the same cost profit uses: a Metrico override, else the Shopify cost, plus custom per-unit COGS items), in total and grouped by variant, product or collection (groupBy). A unit whose cost is unknown is never valued at 0: the value is the known part, labelled PARTIAL, with coverage (the share of units whose cost is known). It also gives slow-moving stock value (more than slowMovingDays of cover, default from the store settings, or no sales in 28 days) and says separately what could not be classified for lack of history. Stock that is untracked is not valued. view=planning gives the merchant’s restock settings: default lead time (days), safety buffer (days of cover) and supplier, with overrides per product or variant; with variantId it gives the values that apply to that variant and whether each comes from the variant, its product or the store default, and says when the merchant has not yet set their own (then they are Metrico starting values, not the merchant’s supplier terms). view=locations lists the locations and whether each counts, with the reason (Metrico’s own setting; a location Shopify does not describe and the merchant has not chosen is not counted and is flagged for review). Read-only: Metrico never changes stock in Shopify.',
    inputSchema: {
      type: 'object',
      properties: {
        view: { enum: ['stock', 'demand', 'forecast', 'valuation', 'planning', 'locations'], description: 'Defaults to stock.' },
        variantId: { type: 'string', description: 'A Metrico variant id, for one variant with its daily history.' },
        days: { type: 'integer', minimum: 1, maximum: 365, description: 'History length for one variant. Defaults to 30.' },
        page: { type: 'integer', minimum: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        search: { type: 'string', description: 'Product title, variant title or SKU.' },
        state: { enum: ['KNOWN', 'UNTRACKED', 'NO_COUNTED_LOCATION'] },
        sort: { enum: ['title', 'available_asc', 'available_desc', 'onHand_desc', 'units28_desc', 'units90_desc', 'urgency', 'days_of_cover_asc', 'value_desc', 'units_desc'], description: 'For valuation: value_desc (default), units_desc or title. For stock: available_asc puts the lowest stock first; Unknown stock is last. For demand: units28_desc (default) or units90_desc. For forecast: urgency (default), days_of_cover_asc, units28_desc or title.' },
        includeNoDemand: { type: 'boolean', description: 'For demand and forecast: include variants with no orders in the last 90 days.' },
        groupBy: { enum: ['variant', 'product', 'collection'], description: 'For valuation. Defaults to variant.' },
        slowMovingDays: { type: 'integer', minimum: 1, maximum: 730, description: 'For valuation: days of cover above which stock is slow-moving. Defaults to the store setting.' },
        onlySlowMoving: { type: 'boolean', description: 'For valuation: only rows with slow-moving stock.' },
        status: { enum: ['ALL', 'REORDER_NOW', 'REORDER_SOON', 'OK', 'OUT_OF_STOCK', 'NOT_ENOUGH_HISTORY', 'NO_DEMAND', 'NO_FORECAST'], description: 'For forecast: only variants with this status or state. Defaults to ALL.' },
      },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const input = z
  .object({
    view: z.enum(['stock', 'demand', 'forecast', 'valuation', 'planning', 'locations']).optional(),
    variantId: z.string().uuid().optional(),
    days: z.number().int().min(1).max(365).optional(),
    page: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    search: z.string().max(150).optional(),
    state: z.enum(['KNOWN', 'UNTRACKED', 'NO_COUNTED_LOCATION']).optional(),
    sort: z.enum(['title', 'available_asc', 'available_desc', 'onHand_desc', 'units28_desc', 'units90_desc', 'urgency', 'days_of_cover_asc', 'value_desc', 'units_desc']).optional(),
    groupBy: z.enum(['variant', 'product', 'collection']).optional(),
    slowMovingDays: z.number().int().min(1).max(730).optional(),
    onlySlowMoving: z.boolean().optional(),
    status: z.enum(['ALL', 'REORDER_NOW', 'REORDER_SOON', 'OK', 'OUT_OF_STOCK', 'NOT_ENOUGH_HISTORY', 'NO_DEMAND', 'NO_FORECAST']).optional(),
    includeNoDemand: z.boolean().optional(),
  })
  .strict();
const names = new Set(INVENTORY_MCP_TOOLS.map((t) => t.name));

export class InventoryMcpToolExecutor {
  constructor(
    private readonly inventory: Pick<InventoryService, 'list' | 'detail' | 'locations'> = inventoryService,
    private readonly demand: Pick<DemandService, 'list' | 'detail'> = demandService,
    private readonly planning: Pick<PlanningService, 'settings' | 'resolve'> = planningService,
    private readonly forecast: Pick<ForecastService, 'list' | 'detail'> = forecastService,
    private readonly valuation: Pick<ValuationService, 'read'> = valuationService,
  ) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_get_inventory') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    const { view, variantId, days, includeNoDemand, status, groupBy, slowMovingDays, onlySlowMoving, ...rest } = input.parse(raw ?? {});
    if (view === 'locations') return this.inventory.locations(storeId);
    if (view === 'valuation') {
      // Validated here and again in the service, so a bad grouping or sort fails the same way as on the REST route.
      const query = {
        ...rest,
        ...(groupBy === undefined ? {} : { groupBy }),
        ...(slowMovingDays === undefined ? {} : { slowMovingDays }),
        ...(onlySlowMoving === undefined ? {} : { onlySlowMoving: String(onlySlowMoving) }),
        ...(variantId === undefined ? {} : { variantId }),
      };
      valuationQuerySchema.parse(query);
      return this.valuation.read(storeId, query as ValuationQuery);
    }
    if (view === 'forecast') {
      if (variantId) return this.forecast.detail(storeId, variantId);
      // Validated here and again in the service, so a bad filter or sort fails the same way as on the REST route.
      const query = { ...rest, ...(status === undefined ? {} : { status }), ...(includeNoDemand === undefined ? {} : { includeNoDemand: String(includeNoDemand) }) };
      forecastListQuerySchema.parse(query);
      return this.forecast.list(storeId, query as ForecastListQuery);
    }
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
