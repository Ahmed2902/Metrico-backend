import { z } from 'zod';

import { storefrontService, type StorefrontService } from '../../storefront/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/**
 * Storefront funnel, sessions and first-party attribution for the connected AI (AHM-236). The same service as
 * `GET /v1/stores/:storeId/tracking/...`, so the API and this tool return the same numbers. No visitor id, checkout
 * token, click id or full URL is ever returned.
 */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };

export const STOREFRONT_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_tracking',
    title: 'Storefront funnel, sessions and first-party attribution',
    description:
      'Read what the Metrico Pixel observed. view=funnel: sessions through product view, add to cart, checkout and purchase, by day and by source, with the purchase stage reconciled to Shopify orders for the same period (the difference is explained); device is not recorded, so there is no device split. view=leaks: where orders are lost, ranked by source and funnel step against the store’s own average rate and the previous period (sources with too few visits are never ranked), the checkouts that did not finish with an estimated worth, and a channel-by-step table. view=sessions: a page of sessions, no personal data (no visitor id, checkout token, click id or full URL; paths are masked, click ids appear only as the kind present); view=session with id: one session with its touches and timeline. view=attribution: Shopify orders by first-party source and touch path (last non-direct model, with coverage) next to what each ad platform reports for itself, kept apart and labelled, Google Ads always "Google Ads (Beta)". Observed behaviour shows where the funnel changes, not why. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        view: { enum: ['funnel', 'leaks', 'sessions', 'session', 'attribution'] },
        days: { type: 'integer', minimum: 1, maximum: 365, description: 'Window in days ending today. Defaults to 30 (sessions: 7, at most 90).' },
        from: { type: 'string', description: 'YYYY-MM-DD, with to.' },
        to: { type: 'string', description: 'YYYY-MM-DD, with from.' },
        id: { type: 'string', description: 'A Metrico session id, for view=session.' },
        page: { type: 'integer', minimum: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        channel: { enum: ['PAID_SOCIAL', 'PAID_SEARCH', 'ORGANIC_SEARCH', 'ORGANIC_SOCIAL', 'EMAIL', 'AFFILIATE', 'REFERRAL', 'DIRECT', 'OTHER', 'UNKNOWN'], description: 'Sessions whose first visit came from this channel.' },
        provider: { enum: ['META', 'GOOGLE', 'TIKTOK', 'INSTAGRAM'] },
        checkoutCompleted: { type: 'boolean' },
        purchased: { type: 'boolean', description: 'Only sessions linked (or not linked) to a genuine Shopify order.' },
        pathLimit: { type: 'integer', minimum: 1, maximum: 50, description: 'Attribution: how many touch paths to return.' },
      },
      required: ['view'],
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const input = z
  .object({
    view: z.enum(['funnel', 'leaks', 'sessions', 'session', 'attribution']),
    days: z.number().int().min(1).max(365).optional(),
    from: z.string().optional(),
    to: z.string().optional(),
    id: z.string().uuid().optional(),
    page: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    channel: z.enum(['PAID_SOCIAL', 'PAID_SEARCH', 'ORGANIC_SEARCH', 'ORGANIC_SOCIAL', 'EMAIL', 'AFFILIATE', 'REFERRAL', 'DIRECT', 'OTHER', 'UNKNOWN']).optional(),
    provider: z.enum(['META', 'GOOGLE', 'TIKTOK', 'INSTAGRAM']).optional(),
    checkoutCompleted: z.boolean().optional(),
    purchased: z.boolean().optional(),
    pathLimit: z.number().int().min(1).max(50).optional(),
  })
  .strict();
const names = new Set(STOREFRONT_MCP_TOOLS.map((t) => t.name));

/** The REST query strings carry booleans as 'true' and 'false', so the tool hands them over the same way. */
const asQuery = (value: Record<string, unknown>) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, typeof v === 'boolean' ? String(v) : v]));

export class StorefrontMcpToolExecutor {
  constructor(private readonly storefront: Pick<StorefrontService, 'funnel' | 'leaks' | 'sessions' | 'session' | 'attribution'> = storefrontService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_get_tracking') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    const { view, id, ...rest } = input.parse(raw ?? {});
    const query = asQuery(rest);
    if (view === 'funnel') return this.storefront.funnel(storeId, query);
    if (view === 'leaks') return this.storefront.leaks(storeId, query);
    if (view === 'attribution') return this.storefront.attribution(storeId, query);
    if (view === 'sessions') return this.storefront.sessions(storeId, query);
    if (!id) throw new Error('id is required for view=session');
    return this.storefront.session(storeId, id);
  }
}
export const storefrontMcpToolExecutor = new StorefrontMcpToolExecutor();
