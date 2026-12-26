import { z } from 'zod';

import { CASH_FORECAST_FLAG, PROFIT_AND_LOSS_FLAG, VAT_REPORT_FLAG, WHO_OWES_WHAT_FLAG, cashForecastQuerySchema, cashForecastService, requireCashForecast, type CashForecastService } from '../../business-performance/index.js';
import { buyingPlanQuerySchema, buyingPlanService, type BuyingPlanService } from '../../inventory/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/** The stock buying plan and the cash forecast for the connected AI: the same services as `inventory/buying-plan` and `business-performance/cash-forecast`. Read-only. */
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
  {
    name: 'metrico_get_cash_forecast',
    title: 'Cash forecast',
    description:
      'Money in and out per week (Sunday to Saturday) and the balance at the end of each week: cash on delivery, card payouts, ad spend, stock payments, shipping and fees, refunds, fixed and one-off costs. Cash, not profit: product cost is not a line, stock is counted when it is paid. Starts from the balance the merchant entered, on their own payout delays, and continues the last 28 days’ pace without growth. includeSuggested adds the buying plan’s orders on the supplier’s terms; adSpendChangePercent changes ads only and keeps sales as they are. An amount that is not known is null, with every later balance, and missing says what to fill in; it is never 0. warning says if and when cash goes below zero or below the merchant’s level. Say the assumptions with the numbers. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        weeks: { type: 'integer', minimum: 4, maximum: 13, default: 13, description: 'Weeks ahead, this week included.' },
        includeSuggested: { type: 'boolean', default: false, description: 'Also pay for the stock the buying plan suggests.' },
        adSpendChangePercent: { type: 'number', minimum: -100, maximum: 200, default: 0, description: 'Try more or less ad spend, for example -50 for half.' },
      },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

/** Tools of a part of Metrico that is hidden unless its store flag is on, and the flag. They are not in the list then. */
export const HIDDEN_TOOLS = { metrico_get_cash_forecast: CASH_FORECAST_FLAG, metrico_get_profit_and_loss: PROFIT_AND_LOSS_FLAG, metrico_get_who_owes_what: WHO_OWES_WHAT_FLAG, metrico_get_vat: VAT_REPORT_FLAG } as const;

const names = new Set(CASH_PLAN_MCP_TOOLS.map((t) => t.name));
const forecastSchema = z
  .object({ weeks: cashForecastQuerySchema.shape.weeks, includeSuggested: z.boolean().default(false), adSpendChangePercent: cashForecastQuerySchema.shape.adSpendChangePercent })
  .strict();
const inputSchema = z.object({ coverDays: buyingPlanQuerySchema.shape.coverDays, limit: z.number().int().min(1).max(200).default(50) }).strict();

export class CashPlanMcpToolExecutor {
  constructor(
    private readonly plan: Pick<BuyingPlanService, 'read'> = buyingPlanService,
    private readonly forecast: Pick<CashForecastService, 'read'> = cashForecastService,
    private readonly requireForecast: (storeId: string) => Promise<void> = requireCashForecast,
  ) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name === 'metrico_get_cash_forecast') {
      await this.requireForecast(storeId);
      const forecast = await this.forecast.read(storeId, forecastSchema.parse(raw ?? {}));
      // A single expense can be one person's salary: the AI gets the lines per week, not the payments behind them.
      return { ...forecast, weeks: forecast.weeks?.map(({ expensePayments: _single, ...week }) => week) };
    }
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
