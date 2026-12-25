import { z } from 'zod';

import { expenseService, type ExpenseService } from '../../costs/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/** Expenses for the connected AI (AHM-324): the same read as `costs/expenses/month`. Totals only: a single expense can be one person's salary. */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };

export const EXPENSES_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_expenses',
    title: 'Expenses of a month',
    description:
      'What the business pays in one month beside product, shipping, payment fees and ads: totals per group (such as Salaries or Rent) and per department, with what is paid and still to pay. expenses is the payments whose day is in the month; cost is what the days of the month cost in profit. They differ on purpose: a yearly 12,000 paid in January is 12,000 of payments and 1,000 of cost. cashOnly (loan repayments, money the owner takes out) is never in profit. Single expenses are not named. An amount that could not be converted makes the total null with knownTotal and notConverted, never 0. Read-only.',
    inputSchema: {
      type: 'object',
      properties: { month: { type: 'string', pattern: '^20\\d{2}-(0[1-9]|1[0-2])$', description: 'A month such as 2026-03. The current month of the store when left out.' } },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const names = new Set(EXPENSES_MCP_TOOLS.map((t) => t.name));
const inputSchema = z.object({ month: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/).optional() }).strict();

export class ExpensesMcpToolExecutor {
  constructor(private readonly expenses: Pick<ExpenseService, 'requireEnabled' | 'month'> = expenseService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_get_expenses') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    const { month } = inputSchema.parse(raw ?? {});
    await this.expenses.requireEnabled(storeId);
    return this.expenses.month(storeId, month);
  }
}
export const expensesMcpToolExecutor = new ExpensesMcpToolExecutor();
