import { z } from 'zod';

import { buyingPlanQuerySchema, buyingPlanService, type BuyingPlanService } from '../../inventory/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/** The stock buying plan for the connected AI. The same service as `GET /v1/stores/:storeId/inventory/buying-plan`. Read-only. */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };

export const CASH_PLAN_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_buying_plan',
    title: 'Stock buying plan',
    description:
      'What stock to order, grouped by supplier: units, cost, the last day to order and when it would arrive, plus the supplier’s payment terms and what is owed to suppliers in the next 30 days. Units = demand over lead time, safety buffer and coverDays, less available stock and stock already coming (the larger of Shopify incoming and open purchases here). A plan, not an order: Metrico never orders or pays. An unknown cost is null and the total is then null with knownCost, never 0. notPlanned lists variants with no forecast and why. The totals cover the whole plan even when the lists are cut by limit. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        coverDays: { type: 'integer', minimum: 7, maximum: 120, default: 30, description: 'How many days the new stock should last after it arrives.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 50, description: 'The most variants to list, soonest order date first. Totals are not affected.' },
      },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const names = new Set(CASH_PLAN_MCP_TOOLS.map((t) => t.name));
const inputSchema = z.object({ coverDays: buyingPlanQuerySchema.shape.coverDays, limit: z.number().int().min(1).max(200).default(50) }).strict();

export class CashPlanMcpToolExecutor {
  constructor(private readonly plan: Pick<BuyingPlanService, 'read'> = buyingPlanService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_get_buying_plan') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    const { coverDays, limit } = inputSchema.parse(raw ?? {});
    const plan = await this.plan.read(storeId, { coverDays });
    const total = plan.suppliers.reduce((sum, s) => sum + s.items.length, 0);
    // The soonest order dates across every supplier are kept, so one big supplier does not push out an urgent item of another.
    const kept = new Set(
      plan.suppliers
        .flatMap((s) => s.items)
        .sort((a, b) => (a.orderBy ?? '9999').localeCompare(b.orderBy ?? '9999'))
        .slice(0, limit)
        .map((i) => i.variantId),
    );
    const suppliers = plan.suppliers.map((s) => {
      const items = s.items.filter((i) => kept.has(i.variantId));
      return { ...s, items, ...(items.length < s.items.length ? { itemsNotShown: s.items.length - items.length } : {}) };
    });
    return {
      ...plan,
      suppliers,
      notPlanned: plan.notPlanned.slice(0, limit),
      ...(total > limit || plan.notPlanned.length > limit ? { shortened: { itemsShown: Math.min(total, limit), itemsTotal: total, notPlannedShown: Math.min(plan.notPlanned.length, limit), notPlannedTotal: plan.notPlanned.length } } : {}),
    };
  }
}
export const cashPlanMcpToolExecutor = new CashPlanMcpToolExecutor();
