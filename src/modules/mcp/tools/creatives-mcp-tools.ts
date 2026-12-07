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
    name: 'metrico_get_top_creatives',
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
  {
    name: 'metrico_get_creative_analysis',
    title: 'Creative analysis: hook, hold, retention, funnel and diagnosis',
    description:
      'Analysis of each ad creative (image or video) over a period, from what the ad platform reports. For video: hook rate (Meta: 3-second plays per impression; TikTok: 2-second views per impression), hold rate (Meta: ThruPlays per 3-second play; TikTok: 6-second views per 2-second view), share of plays reaching 25, 50, 75, 95 and 100 percent, average watch time where reported, and the stage where most viewers leave. For every ad: click rate, funnel (impressions, clicks, landing views, add to cart, checkout, purchases where the platform reports them), result figures labelled as platform-reported, change against the period before, and a plain-language diagnosis (weak hook, watched but not clicking, clicks not reaching the cart, strong across the funnel) with its numbers. Each ad is compared with this account’s own median for the same platform and media type, never an outside benchmark, and the diagnosis stays quiet with too little data or fewer than three comparable ads. Pass adId for one ad. Google Ads video has no 3-second hook: it shows video views, view rate and watch quartiles per impression, and hook and hold are Unknown with the reason. Observed behaviour, not a cause. Read-only: Metrico never edits ads.',
    inputSchema: {
      type: 'object',
      properties: {
        adId: { type: 'string', description: 'A Metrico ad id, for one ad.' },
        days: { type: 'integer', minimum: 1, maximum: 90, description: 'Window in days ending today. Defaults to 14.' },
        from: { type: 'string', description: 'YYYY-MM-DD, with to.' },
        to: { type: 'string', description: 'YYYY-MM-DD, with from.' },
        provider: { enum: ['META', 'TIKTOK', 'GOOGLE_ADS'] },
        mediaType: { enum: ['VIDEO', 'IMAGE'] },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'How many ads to return, biggest spend first. Defaults to 25.' },
      },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const input = z.object({ weeksAgo: z.number().int().min(0).max(12).optional(), provider: z.enum(['META', 'TIKTOK', 'GOOGLE_ADS']).optional(), limit: z.number().int().min(1).max(25).optional() }).strict();
const analysisInput = z
  .object({
    adId: z.string().uuid().optional(),
    days: z.number().int().min(1).max(90).optional(),
    from: z.string().optional(),
    to: z.string().optional(),
    provider: z.enum(['META', 'TIKTOK', 'GOOGLE_ADS']).optional(),
    mediaType: z.enum(['VIDEO', 'IMAGE']).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();
const names = new Set(CREATIVES_MCP_TOOLS.map((t) => t.name));

export class CreativesMcpToolExecutor {
  constructor(private readonly creatives: Pick<CreativesService, 'topCreatives' | 'analysis' | 'analysisDetail'> = creativesService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name === 'metrico_get_creative_analysis') {
      const { adId, ...query } = analysisInput.parse(raw ?? {});
      return adId ? this.creatives.analysisDetail(storeId, adId, query) : this.creatives.analysis(storeId, query);
    }
    if (name !== 'metrico_get_top_creatives') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    // The same parsing as the REST route, so both return the same numbers.
    return this.creatives.topCreatives(storeId, topCreativesQuerySchema.parse(input.parse(raw ?? {})));
  }
}
export const creativesMcpToolExecutor = new CreativesMcpToolExecutor();
