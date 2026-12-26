import { profitAndLossQuerySchema, profitAndLossService, type ProfitAndLossService } from '../../business-performance/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/** The monthly profit and loss for the connected AI (AHM-325): the same read as the page. Expenses are group totals only. */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };

export const PROFIT_AND_LOSS_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_profit_and_loss',
    title: 'Profit and loss of a month',
    description:
      'One month from gross sales to net profit, line by line, beside the month before. When `closing` is set the merchant closed the month: the figures are as closed, and `closing.changes` lists the lines that would be different now. A null amount is Unknown, never 0: `missing` says why and how many. Lines with sign 1 add and sign -1 take away; totals and the lines outside the profit have sign 0. Sales are assumed at order creation. Expenses are totals per group; single expenses are not named. Read-only.',
    inputSchema: {
      type: 'object',
      properties: { month: { type: 'string', pattern: '^20\\d{2}-(0[1-9]|1[0-2])$', description: 'A month such as 2026-03. The current month of the store when left out.' } },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const names = new Set(PROFIT_AND_LOSS_MCP_TOOLS.map((t) => t.name));

export class ProfitAndLossMcpToolExecutor {
  constructor(private readonly service: Pick<ProfitAndLossService, 'read'> = profitAndLossService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_get_profit_and_loss') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    return this.service.read(storeId, profitAndLossQuerySchema.pick({ month: true }).strict().parse(raw ?? {}));
  }
}
export const profitAndLossMcpToolExecutor = new ProfitAndLossMcpToolExecutor();
