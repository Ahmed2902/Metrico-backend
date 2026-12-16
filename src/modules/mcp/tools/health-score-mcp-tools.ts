import { z } from 'zod';

import { healthScoreService, type HealthScoreService } from '../../business-performance/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/** Business health score for the connected AI (AHM-297). The same service as `GET /v1/stores/:storeId/business-performance/health-score`. Read-only. */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };

export const HEALTH_SCORE_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_health_score',
    title: 'Business health score',
    description:
      'A 0 to 100 health score for the business from five explained parts: margin against target (default 20%), ad efficiency against break-even, cash on delivery collected against on the road, delivery rate, and data coverage (product costs known). Each part has its own score, the number behind it and the screen to fix it. A part with Unknown inputs is left out and the score says how many parts it is based on, never filled with a guess. Cash and delivery need a connected courier. Includes a weekly trend of margin, ad efficiency and data coverage. Read-only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema,
    annotations,
  },
] as const;

const names = new Set(HEALTH_SCORE_MCP_TOOLS.map((t) => t.name));

export class HealthScoreMcpToolExecutor {
  constructor(private readonly pace: Pick<HealthScoreService, 'read'> = healthScoreService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_get_health_score') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    z.object({}).strict().parse(raw ?? {});
    return this.pace.read(storeId);
  }
}
export const healthScoreMcpToolExecutor = new HealthScoreMcpToolExecutor();
