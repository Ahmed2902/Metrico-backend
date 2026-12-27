import { z } from 'zod';

import { profitAndLossQuerySchema, profitAndLossService, vatQuerySchema, vatService, whoOwesWhatService, type ProfitAndLossService, type VatService, type WhoOwesWhatService } from '../../business-performance/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/** The books for the connected AI (AHM-325, AHM-330): the same reads as the pages. Single expenses are never named. */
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
  {
    name: 'metrico_get_who_owes_what',
    title: 'Who owes what',
    description:
      'Money owed to the business and by it, today. owedToYou.payouts: cash on delivery at the courier and card payments at payment companies, with what is late, what is expected when, and their fees. owedToYou.customers: orders customers have not paid. youOwe: open supplier bills and late expenses as a total. No bank is read: a payout counts as owed until its usual payout day, or from the day after the merchant said it was paid up to. A null amount is Unknown, never 0; knownAmount is the part that is known. Read-only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema,
    annotations,
  },
  {
    name: 'metrico_get_vat',
    title: 'VAT of a month',
    description:
      'VAT customers paid (Shopify’s tax, after returns), per rate, VAT paid on expenses, stock purchases, the fees the courier and payment companies took themselves (paid.fees) and other invoices, and the difference. A null amount is Unknown, never 0: `knownAmount` is what is known, so “at least”. paid.notSaid counts what does not say its VAT yet. paid.notIncluded names bills Metrico never sees. It is not a tax return and not what is owed to the tax office: an accountant decides that.',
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
  constructor(
    private readonly service: Pick<ProfitAndLossService, 'read'> = profitAndLossService,
    private readonly owed: Pick<WhoOwesWhatService, 'read'> = whoOwesWhatService,
    private readonly vat: Pick<VatService, 'read'> = vatService,
  ) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name === 'metrico_get_who_owes_what') {
      z.object({}).strict().parse(raw ?? {});
      const answer = await this.owed.read(storeId);
      // A single expense can be one person's salary: the AI gets the total.
      const { items: _single, ...expenses } = answer.youOwe.expenses;
      return { ...answer, youOwe: { ...answer.youOwe, expenses } };
    }
    if (name === 'metrico_get_vat') {
      const answer = await this.vat.read(storeId, vatQuerySchema.strict().parse(raw ?? {}));
      const { items: _single, ...expenses } = answer.paid.expenses;
      return { ...answer, paid: { ...answer.paid, expenses } };
    }
    if (name !== 'metrico_get_profit_and_loss') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    return this.service.read(storeId, profitAndLossQuerySchema.pick({ month: true }).strict().parse(raw ?? {}));
  }
}
export const profitAndLossMcpToolExecutor = new ProfitAndLossMcpToolExecutor();
