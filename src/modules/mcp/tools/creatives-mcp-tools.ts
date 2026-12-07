import { z } from 'zod';

import { creativesService, topCreativesQuerySchema, type CreativesService } from '../../creatives/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/**
 * Top creatives of the week, read-only (AHM-190). The same read as the Home and Ads screens. Every item says whether it
 * was ranked by Shopify purchases (Metrico Pixel) or by purchases the ad platform reports. Creative drafting stays with
 * the connected AI: this tool gives it the evidence (what works, what is wearing out), never a provider write.
 */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };

export const CREATIVES_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'stride_get_top_creatives',
    title: 'Top creatives of the week and fatigue signals',
    description:
      'The best-performing ads of the last completed store-local week (Sunday to Saturday) across Meta, TikTok and Google Ads, with each ad’s creative (thumbnail, format, headline and ad copy where the platform returns them), spend, impressions, click-through, frequency and result. Every item states its ranking basis: Shopify purchases where the ad was the last touch (Metrico Pixel), or purchases the platform reports (not Shopify truth). Each item also carries fatigue symptoms versus the week before (frequency up, click-through down, cost per purchase up), Unknown where the platform reports no frequency or there was too little spend. Use this before drafting new ad variants. Read-only: Metrico never edits ads.',
    inputSchema: {
      type: 'object',
      properties: {
        weeksAgo: { type: 'integer', minimum: 0, maximum: 12, description: '0 (default) is the most recent completed week.' },
        provider: { enum: ['META', 'TIKTOK', 'GOOGLE_ADS'], description: 'Limit to one ad platform.' },
        limit: { type: 'integer', minimum: 1, maximum: 25, description: 'How many ads to return. Defaults to 10.' },
      },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const input = z.object({ weeksAgo: z.number().int().min(0).max(12).optional(), provider: z.enum(['META', 'TIKTOK', 'GOOGLE_ADS']).optional(), limit: z.number().int().min(1).max(25).optional() }).strict();
const names = new Set(CREATIVES_MCP_TOOLS.map((t) => t.name));

export class CreativesMcpToolExecutor {
  constructor(private readonly creatives: Pick<CreativesService, 'topCreatives'> = creativesService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'stride_get_top_creatives') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    // The same parsing as the REST route, so both return the same numbers.
    return this.creatives.topCreatives(storeId, topCreativesQuerySchema.parse(input.parse(raw ?? {})));
  }
}
export const creativesMcpToolExecutor = new CreativesMcpToolExecutor();
