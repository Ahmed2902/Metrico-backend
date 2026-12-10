import { z } from 'zod';
import { AppError } from '../../../errors/app-error.js';
import { commerceService } from '../../commerce/index.js';
import { commerceAdvisorReadService } from '../../commerce/index.js';
import { forecastService, type ForecastService } from '../../inventory/index.js';

export type McpToolDefinition = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  annotations: {
    readOnlyHint: true;
    destructiveHint: false;
    idempotentHint: true;
    openWorldHint: false;
  };
};
const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;
const outputSchema = {
  type: 'object',
  properties: { data: {} },
  required: ['data'],
  additionalProperties: false,
};
const inputSchema = {
  type: 'object',
  properties: { days: { type: 'integer', enum: [7, 28], default: 7 } },
  additionalProperties: false,
};
const tool = (name: string, title: string, description: string): McpToolDefinition => ({
  name,
  title,
  description,
  inputSchema,
  outputSchema,
  annotations,
});
export const COMMERCE_MCP_TOOLS: readonly McpToolDefinition[] = [
  tool(
    'metrico_get_store_context',
    'Store context',
    'Shopify store name, currency, timezone and synchronization status. No advertising connection is required.',
  ),
  tool(
    'metrico_get_commerce_knowledge',
    'Metrico capabilities',
    'Available automatic Shopify analyses and their evidence limitations.',
  ),
  tool(
    'metrico_get_commerce_snapshot',
    'Store health',
    'Start here: paid-order product sales, previous-period comparison, product contributors, automatic findings and data readiness. Days are completed store-local days. Shipping/tax are excluded. Complements the cross-domain advertising-advisor snapshot.',
  ),
  tool(
    'metrico_get_commerce_findings',
    'Commerce findings',
    'Get measured values and the explicit rule threshold crossed for Shopify commerce findings. No probability or confidence grade is implied. Use this for why did Metrico flag this? questions. Review state, limitations and suggested checks are included. Advice only; no action is executed.',
  ),
  tool(
    'metrico_get_sales_changes',
    'Sales changes',
    'Reconciled product sales changes and unit versus realized-price/mix contributions. No causal or advertising attribution claim.',
  ),
  tool(
    'metrico_get_inventory_health',
    'Inventory health',
    'Stock runway and reorder status per variant, most urgent first: days of cover at the pace over the last 28 days the variant could be bought, expected stock-out date, reorder point from the merchant’s lead time and safety buffer, and the confidence of each. The same numbers as metrico_get_inventory view=forecast (prefer that tool for filters, demand, valuation and planning). The days input does not apply: the forecast uses the last 28 days. Physical warehouse accuracy is unknown.',
  ),
  tool(
    'metrico_get_refunds',
    'Refund cohorts',
    'Product refund rates with 30-day follow-up, comparing equally aged sale cohorts. Refunds are not necessarily physical returns.',
  ),
  tool(
    'metrico_get_discounts',
    'Discount dependency',
    'Allocated product discounts, gross/net product sales and prior-period comparisons. Does not infer profit impact.',
  ),
  tool(
    'metrico_get_baskets',
    'Bought-together opportunities',
    'Distinct-product basket associations with pair counts, denominators and lift. Sparse samples are withheld; association is not incremental revenue.',
  ),
  tool(
    'metrico_get_briefs',
    'Weekly briefs',
    'Persisted Shopify business briefs with period-labelled evidence snapshots.',
  ),
];
const args = z.object({ days: z.union([z.literal(7), z.literal(28)]).default(7) }).strict();
export class CommerceMcpToolExecutor {
  constructor(private readonly forecast: Pick<ForecastService, 'list'> = forecastService) {}

  async call(storeId: string, name: string, raw: unknown) {
    const { days } = args.parse(raw ?? {});
    // One source for inventory numbers (AHM-201): the forecast the Inventory screens and findings use, not a second calculation.
    if (name === 'metrico_get_inventory_health') return this.forecast.list(storeId, { limit: 25 });
    if (name === 'metrico_get_store_context') return commerceAdvisorReadService.context(storeId);
    if (name === 'metrico_get_commerce_knowledge') return commerceAdvisorReadService.catalog();
    if (name === 'metrico_get_briefs') return commerceService.briefs(storeId);
    if (name === 'metrico_get_commerce_findings') return commerceService.findings(storeId, days);
    if (!COMMERCE_MCP_TOOLS.some((t) => t.name === name))
      throw new AppError(
        'This tool has been retired. Refresh the Metrico tool list.',
        404,
        'MCP_TOOL_RETIRED',
      );
    const snapshot = await commerceService.read(storeId, days);
    const context = {
      window: snapshot.window,
      currency: snapshot.currency,
      readiness: snapshot.readiness,
      methodology: snapshot.methodology,
    };
    switch (name) {
      case 'metrico_get_commerce_snapshot':
        return snapshot;
      case 'metrico_get_sales_changes':
        return {
          ...context,
          current: snapshot.current,
          comparison: snapshot.comparison,
          change: snapshot.change,
          products: snapshot.products,
        };
      case 'metrico_get_refunds':
        return { ...context, cohorts: snapshot.refundCohorts };
      case 'metrico_get_discounts':
        return { ...context, products: snapshot.products };
      case 'metrico_get_baskets':
        return { ...context, pairs: snapshot.pairs, coverage: snapshot.basketCoverage };
      default:
        throw new AppError('Tool not found', 404, 'MCP_TOOL_NOT_FOUND');
    }
  }
}
export const commerceMcpToolExecutor = new CommerceMcpToolExecutor();
