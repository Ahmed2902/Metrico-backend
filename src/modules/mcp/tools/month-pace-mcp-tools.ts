import { z } from 'zod';

import { monthPaceService, type MonthPaceService } from '../../business-performance/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/** Month-to-date pace for the connected AI (AHM-295). The same service as `GET /v1/stores/:storeId/business-performance/month-pace`. Read-only. */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };

export const MONTH_PACE_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_month_pace',
    title: 'Month-to-date pace',
    description:
      'Where the current month (store time zone) is heading: sales, ad spend, contribution after ads and net profit so far and projected for the month end, compared with the Brain’s monthly revenue target and target margin when set (on pace, ahead or behind, with the gap). A projection (completed-day average times days left, weekday-shaped with four weeks of history, fixed monthly costs counted for the whole month), not a result. A line is null (Unknown) when a day’s input is Unknown, never 0. With fewer than 3 full days it says too early. Read-only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema,
    annotations,
  },
] as const;

const names = new Set(MONTH_PACE_MCP_TOOLS.map((t) => t.name));

export class MonthPaceMcpToolExecutor {
  constructor(private readonly pace: Pick<MonthPaceService, 'read'> = monthPaceService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_get_month_pace') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    z.object({}).strict().parse(raw ?? {});
    return this.pace.read(storeId);
  }
}
export const monthPaceMcpToolExecutor = new MonthPaceMcpToolExecutor();
