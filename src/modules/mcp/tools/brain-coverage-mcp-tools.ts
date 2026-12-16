import { z } from 'zod';

import { brainCoverageService } from '../../inventory/index.js';
import type { BrainCoverageService } from '../../business-knowledge/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/** The Brain coverage meter and its open questions (AHM-291). The same service as `GET /v1/stores/:storeId/business-brain/coverage`. Read-only. */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };

export const BRAIN_COVERAGE_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_brain_coverage',
    title: 'Business Brain coverage and open questions',
    description:
      'How complete the merchant’s Business Brain is (a 0-100 score over fixed topics, with product-cost coverage counted gradually) and the ranked questions only the owner can answer, each with what answering it unlocks. Questions come from fixed rules, not generated text. Use it to ask the merchant the most valuable missing thing. Read-only; the Brain is edited in the Metrico app.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema,
    annotations,
  },
] as const;

const names = new Set(BRAIN_COVERAGE_MCP_TOOLS.map((t) => t.name));

export class BrainCoverageMcpToolExecutor {
  constructor(private readonly service: Pick<BrainCoverageService, 'read'> = brainCoverageService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_get_brain_coverage') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    z.object({}).strict().parse(raw ?? {});
    return this.service.read(storeId);
  }
}
export const brainCoverageMcpToolExecutor = new BrainCoverageMcpToolExecutor();
