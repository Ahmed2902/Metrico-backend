import { z } from 'zod';

import { adFundsService, adsEntityQuerySchema, adsRangeSchema, adsService, adsTrendQuerySchema, type AdFundsService, type AdsService } from '../../ads/index.js';
import { billingService, type BillingService } from '../../billing/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/**
 * The Ads screen reads, for the connected AI (AHM-194). The same service as `GET /v1/stores/:storeId/ads/...`, so the
 * API and this tool return the same numbers. Spend by channel is the Money screen's ad-spend line. Google Ads always
 * comes back labelled "Google Ads (Beta)".
 */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };

export const ADS_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_ads',
    title: 'Ads overview, campaigns, ad groups, ads, daily trend, regions and days of spend left',
    description:
      'Read the Ads screen. view=product_sales: net sales of pixel-credited paid orders per product, split into matched (the campaign advertises the product), mismatched, noTag (no campaign id) and notKnown (no product linked to the campaign); an amount is null, never 0 or a part, while its lines cannot be read or are being recalculated. Overview also gives deliveredRoas (courier stores): ROAS on delivered orders and what moved it; campaigns, groups and ads carry roasDrivers. view=overview: ad spend by channel (the same amounts as the Money screen’s ad-spend line), what each platform reports (clicks, platform-counted purchases and value, ROAS: not Shopify truth) next to the Shopify orders the Metrico Pixel credits to that channel, and per-platform data quality (sync freshness, metrics the platform cannot give, currency handling). view=campaigns, view=groups (ad groups, and Google asset groups, which have no per-ad level) or view=ads: the list, or one item with id. view=trend: daily spend, impressions, clicks, CTR, CPC, CPM, platform-reported conversions, value and ROAS for each connected channel in the same shape, with Google Ads split by campaign type (days with no synced data are null, not zero; delivery by device is Unknown). view=regions: orders and order value by region (Egypt governorates, "Unknown region" never guessed), delivery outcomes by region when a courier is connected ("Connect a courier to see this" otherwise); spend by region is Unknown. Google Ads is always labelled "Google Ads (Beta)". Read-only. view=funds: how many days of ad spend each account has left (Meta account spending limit, TikTok balance); Meta does not share a prepaid balance, so that is Unknown, never 0.',
    inputSchema: {
      type: 'object',
      properties: {
        view: { enum: ['overview', 'campaigns', 'groups', 'ads', 'trend', 'regions', 'funds', 'product_sales'] },
        days: { type: 'integer', minimum: 1, maximum: 365, description: 'Window in days ending today. Defaults to 30.' },
        from: { type: 'string', description: 'YYYY-MM-DD, with to.' },
        to: { type: 'string', description: 'YYYY-MM-DD, with from.' },
        provider: { enum: ['ALL', 'META', 'TIKTOK', 'GOOGLE_ADS'], description: 'For campaigns, groups, ads and trend. Defaults to ALL.' },
        id: { type: 'string', description: 'A Metrico campaign or ad id, for a single item.' },
        page: { type: 'integer', minimum: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        search: { type: 'string' },
        campaignId: { type: 'string', description: 'Only ads of this campaign.' },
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
    view: z.enum(['overview', 'campaigns', 'groups', 'ads', 'trend', 'regions', 'funds', 'product_sales']),
    days: z.number().int().min(1).max(365).optional(),
    from: z.string().optional(),
    to: z.string().optional(),
    provider: z.enum(['ALL', 'META', 'TIKTOK', 'GOOGLE_ADS']).optional(),
    id: z.string().uuid().optional(),
    page: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    search: z.string().max(150).optional(),
    campaignId: z.string().uuid().optional(),
  })
  .strict();
const names = new Set(ADS_MCP_TOOLS.map((t) => t.name));

export class AdsMcpToolExecutor {
  constructor(
    private readonly ads: Pick<AdsService, 'overview' | 'entityList' | 'regions' | 'trend' | 'productSales'> = adsService,
    private readonly billing: Pick<BillingService, 'requireEntitlement'> = billingService,
    private readonly funds: Pick<AdFundsService, 'read'> = adFundsService,
  ) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_get_ads') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    const { view, id, ...rest } = input.parse(raw ?? {});
    // The same schemas as the REST routes, so both return the same numbers.
    if (view === 'overview') return this.ads.overview(storeId, adsRangeSchema.parse(rest));
    if (view === 'regions') return this.ads.regions(storeId, adsRangeSchema.parse(rest));
    if (view === 'funds') return this.funds.read(storeId);
    if (view === 'trend') return this.ads.trend(storeId, adsTrendQuerySchema.parse(rest));
    // Individual ads and product × ads reads are Pro, the same boundary as GET /ads/ads and /ads/product-sales.
    if (view === 'ads' || view === 'product_sales') await this.billing.requireEntitlement(storeId, 'PRODUCT_ADS');
    if (view === 'product_sales') return this.ads.productSales(storeId, adsRangeSchema.parse(rest));
    return this.ads.entityList(storeId, view === 'campaigns' ? 'CAMPAIGN' : view === 'groups' ? 'GROUP' : 'AD', adsEntityQuerySchema.parse(rest), id);
  }
}
export const adsMcpToolExecutor = new AdsMcpToolExecutor();
