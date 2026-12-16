import { z } from 'zod';

import { EXPLAIN_METRICS, explainQuerySchema, metricExplainService, type MetricExplainService } from '../../business-performance/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/** "How it adds up" for the connected AI (AHM-289). The same service as `GET /v1/stores/:storeId/business-performance/explain/:metric`. Read-only. */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } as const;

export const EXPLAIN_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_explain_metric',
    title: 'How a headline number adds up',
    description:
      'Explain one headline number: the formula in plain words, each input with its value, state (known, partial, unknown) and source, the date range, what is missing, and whether the inputs add up to the number shown. Metrics: sales, netProfit, contributionAfterAds, adSpend, roas, breakEvenRoas, deliveryRate, codCollected. An Unknown input makes the result Unknown or Partial and is named, never shown as 0. deliveryRate and codCollected need a connected courier. The inputs are lines of the same Money read the screens use. Read-only.',
    inputSchema: {
      type: 'object',
      properties: { metric: { enum: [...EXPLAIN_METRICS] }, days: { type: 'integer', minimum: 1, maximum: 365, description: 'Window length in days. Defaults to 30.' }, from: { ...date, description: 'Start date (store time zone).' }, to: { ...date, description: 'End date (store time zone).' } },
      required: ['metric'],
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const input = z.object({ metric: z.enum(EXPLAIN_METRICS), days: z.number().int().min(1).max(365).optional(), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).strict();
const names = new Set(EXPLAIN_MCP_TOOLS.map((t) => t.name));

export class ExplainMcpToolExecutor {
  constructor(private readonly explain: Pick<MetricExplainService, 'read'> = metricExplainService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_explain_metric') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    const query = explainQuerySchema.parse(input.parse(raw ?? {}));
    return this.explain.read(storeId, query);
  }
}
export const explainMcpToolExecutor = new ExplainMcpToolExecutor();
