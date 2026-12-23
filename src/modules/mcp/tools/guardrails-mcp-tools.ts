import { guardrailsQuerySchema, guardrailsService, type GuardrailsService } from '../../business-performance/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/** The merchant's guardrails against real numbers (AHM-292). The same service as `GET /v1/stores/:storeId/business-performance/guardrails`. Read-only advice. */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };

export const GUARDRAILS_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_guardrails',
    title: 'Guardrails',
    description:
      'The hard limits the merchant set in the Brain (maximum daily ad spend in total and per channel, largest share of spend on one campaign, minimum contribution margin %, maximum refusal rate %, minimum cash position) checked against real numbers. Each limit is CROSSED (with the number, the limit and the money at stake), OK, NOT_SET (nothing runs), UNKNOWN (the number is not known, never treated as fine) or NEEDS_COURIER. Crossed limits come first and outrank ordinary findings. Advice only: guardrails never act on any platform. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 365, description: 'Look-back window in days (default 30).' },
        from: { type: 'string', description: 'Range start, YYYY-MM-DD in the store timezone.' },
        to: { type: 'string', description: 'Range end, YYYY-MM-DD in the store timezone.' },
      },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const names = new Set(GUARDRAILS_MCP_TOOLS.map((t) => t.name));

export class GuardrailsMcpToolExecutor {
  constructor(private readonly service: Pick<GuardrailsService, 'read'> = guardrailsService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_get_guardrails') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    return this.service.read(storeId, guardrailsQuerySchema.parse(raw ?? {}));
  }
}
export const guardrailsMcpToolExecutor = new GuardrailsMcpToolExecutor();
