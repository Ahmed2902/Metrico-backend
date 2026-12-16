import { whatIfQuerySchema, whatIfService, type WhatIfService } from '../../business-performance/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/** The break-even "what if" for the connected AI (AHM-296). The same service as `GET /v1/stores/:storeId/business-performance/what-if`. Read-only; nothing here changes real data. */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };
const number = (description: string) => ({ type: 'number', minimum: 0, description });

export const WHAT_IF_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_what_if',
    title: 'Break-even what-if',
    description:
      'Answers "what if I raise the price by 50, or my delivery rate drops to 60%?". Starts from the store’s real per-order numbers for the range and returns profit per order, contribution margin, break-even ROAS and break-even CPA for today and for the scenario side by side. Pass only the inputs to change (per-order amounts in the store currency; deliveryRate in percent). A missing input is Unknown, not zero, and a delivery rate typed without a courier is marked Assumed. Read-only: nothing is saved or changed.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 365, description: 'Look-back window in days (default 30).' },
        from: { type: 'string', description: 'Range start, YYYY-MM-DD in the store timezone.' },
        to: { type: 'string', description: 'Range end, YYYY-MM-DD in the store timezone.' },
        price: number('Revenue per order after the change.'),
        productCost: number('Product cost per order.'),
        shippingCost: number('Shipping cost per order.'),
        paymentFees: number('Payment and COD fees per order.'),
        otherCosts: number('Other variable costs per order.'),
        shippingCharged: number('Shipping the customer pays, per order.'),
        deliveryRate: { type: 'number', minimum: 0, maximum: 100, description: 'Share of orders delivered, in percent.' },
      },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const names = new Set(WHAT_IF_MCP_TOOLS.map((t) => t.name));

export class WhatIfMcpToolExecutor {
  constructor(private readonly service: Pick<WhatIfService, 'read'> = whatIfService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_what_if') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    return this.service.read(storeId, whatIfQuerySchema.parse(raw ?? {}));
  }
}
export const whatIfMcpToolExecutor = new WhatIfMcpToolExecutor();
