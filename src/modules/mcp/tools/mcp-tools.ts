import { BRAIN_MCP_TOOLS, brainMcpToolExecutor } from './brain-mcp-tools.js';
import { COMMERCE_MCP_TOOLS, commerceMcpToolExecutor } from './commerce-mcp-tools.js';
import { describeWithGuidance } from './mcp-tool-guidance.js';
import { featureFlagService } from '../../feature-flags/index.js';
import { overviewForAi, readSalesBasis } from './overview-profit.js';
import { START_HERE_RULES, nextSteps } from './mcp-start-here.js';
import { UNLISTED_LEGACY_TOOLS, canonicalToolName } from './mcp-tool-names.js';
import { ADS_MCP_TOOLS, adsMcpToolExecutor } from './ads-mcp-tools.js';
import { DELIVERY_HEALTH_MCP_TOOLS, deliveryHealthMcpToolExecutor } from './delivery-health-mcp-tools.js';
import { HEALTH_SCORE_MCP_TOOLS, healthScoreMcpToolExecutor } from './health-score-mcp-tools.js';
import { LOST_STUCK_MCP_TOOLS, lostStuckMcpToolExecutor } from './lost-stuck-mcp-tools.js';
import { CANCELLED_MCP_TOOLS, cancelledMcpToolExecutor } from './cancelled-mcp-tools.js';
import { MONTH_PACE_MCP_TOOLS, monthPaceMcpToolExecutor } from './month-pace-mcp-tools.js';
import { CASH_PLAN_MCP_TOOLS, cashPlanMcpToolExecutor } from './cash-plan-mcp-tools.js';
import { PROFIT_AND_LOSS_MCP_TOOLS, profitAndLossMcpToolExecutor } from './profit-and-loss-mcp-tools.js';
import { EXPENSES_MCP_TOOLS, expensesMcpToolExecutor } from './expenses-mcp-tools.js';
import { EXPLAIN_MCP_TOOLS, explainMcpToolExecutor } from './explain-mcp-tools.js';
import { GUARDRAILS_MCP_TOOLS, guardrailsMcpToolExecutor } from './guardrails-mcp-tools.js';
import { PRICE_CHANGES_MCP_TOOLS, priceChangesMcpToolExecutor } from './price-changes-mcp-tools.js';
import { NEEDS_ATTENTION_MCP_TOOLS, needsAttentionMcpToolExecutor } from './needs-attention-mcp-tools.js';
import { WHAT_IF_MCP_TOOLS, whatIfMcpToolExecutor } from './what-if-mcp-tools.js';
import { BRAIN_COVERAGE_MCP_TOOLS, brainCoverageMcpToolExecutor } from './brain-coverage-mcp-tools.js';
import { INVENTORY_MCP_TOOLS, inventoryMcpToolExecutor } from './inventory-mcp-tools.js';
import { STOREFRONT_MCP_TOOLS, storefrontMcpToolExecutor } from './storefront-mcp-tools.js';
import { CREATIVES_MCP_TOOLS, creativesMcpToolExecutor } from './creatives-mcp-tools.js';
import { CUSTOMERS_MCP_TOOLS, customersMcpToolExecutor } from './customers-mcp-tools.js';
import { MONEY_MCP_TOOLS, moneyMcpToolExecutor } from './money-mcp-tools.js';
import { z } from 'zod';
import { AppError } from '../../../errors/app-error.js';
import {
  billingService,
  type BillingService,
  type V1AdProvider,
} from '../../billing/index.js';
import {
  advisorReadService,
  type AdvisorReadService,
} from '../../business-knowledge/index.js';
import { dataQualityService } from '../../data-quality/index.js';
import { courierModeService, deliveryService } from '../../delivery/index.js';
import { currentRecommendations, recommendationLifecycleService, type RecommendationLifecycleService } from '../../intelligence/index.js';

const days = z.number().int().min(1).max(365).optional();
const page = z.number().int().min(1).optional();
const limit = z.number().int().min(1).max(100).optional();
const fresh = z.boolean().optional();

export type McpToolDefinition = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  annotations: {
    readOnlyHint: true;
    destructiveHint: false;
    idempotentHint: true;
    openWorldHint: false;
  };
};

const readAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const objectOutputSchema = {
  type: 'object',
  properties: { data: {} },
  required: ['data'],
  additionalProperties: false,
};

function schema(properties: Record<string, unknown>, required: string[] = []) {
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

const paginationProperties = {
  days: {
    type: 'integer',
    minimum: 1,
    maximum: 365,
    description: 'Analysis window in days. Defaults to 30.',
  },
  page: { type: 'integer', minimum: 1, description: '1-based page. Defaults to 1.' },
  limit: {
    type: 'integer',
    minimum: 1,
    maximum: 100,
    description: 'Maximum rows. Defaults to 50.',
  },
};

const advisorEntityTypes = [
  'PRODUCT',
  'COLLECTION',
  'CAMPAIGN',
  'GROUP',
  'AD',
  'CREATIVE',
  'LANDING_PAGE',
  'ATTRIBUTION_SOURCE',
  'RECOMMENDATION',
] as const;

const paidMediaSearchTypes = new Set(['CAMPAIGN', 'GROUP', 'AD', 'CREATIVE']);
const paidMediaProviders: readonly V1AdProvider[] = ['META', 'TIKTOK', 'GOOGLE_ADS'];

function providerAccessBlock(error: unknown): error is AppError {
  return (
    error instanceof AppError &&
    (error.code === 'PLAN_AD_CHANNEL_LIMIT' || error.code === 'PLAN_CHANNEL_SELECTION_REQUIRED')
  );
}

const RAW_MCP_TOOLS: readonly McpToolDefinition[] = [
  ...COMMERCE_MCP_TOOLS,
  ...BRAIN_MCP_TOOLS,
  ...MONEY_MCP_TOOLS,
  ...CUSTOMERS_MCP_TOOLS,
  ...CREATIVES_MCP_TOOLS,
  ...ADS_MCP_TOOLS,
  ...DELIVERY_HEALTH_MCP_TOOLS,
  ...LOST_STUCK_MCP_TOOLS,
  ...HEALTH_SCORE_MCP_TOOLS,
  ...STOREFRONT_MCP_TOOLS,
  ...INVENTORY_MCP_TOOLS,
  ...CANCELLED_MCP_TOOLS,
  ...MONTH_PACE_MCP_TOOLS,
  ...CASH_PLAN_MCP_TOOLS,
  ...EXPENSES_MCP_TOOLS,
  ...PROFIT_AND_LOSS_MCP_TOOLS,
  ...EXPLAIN_MCP_TOOLS,
  ...NEEDS_ATTENTION_MCP_TOOLS,
  ...WHAT_IF_MCP_TOOLS,
  ...GUARDRAILS_MCP_TOOLS,
  ...PRICE_CHANGES_MCP_TOOLS,
  ...BRAIN_COVERAGE_MCP_TOOLS,
  {
    name: 'metrico_start_here',
    title: 'Start here',
    description:
      'The first call in a conversation. Returns who the store is, whether a courier is connected, the rules for reading Metrico’s numbers, and an ordered list of the tools to call next for each kind of question.',
    inputSchema: schema({}),
    outputSchema: objectOutputSchema,
    annotations: readAnnotations,
  },
  {
    name: 'metrico_get_context',
    title: 'Get Metrico business context',
    description:
      'Get the connected merchant/store identity, currency, timezone, domains, integration readiness, freshness, and Metrico truth-model rules. Use this before making assumptions about what data is connected or which currency/timezone applies.',
    inputSchema: schema({}),
    outputSchema: objectOutputSchema,
    annotations: readAnnotations,
  },
  {
    name: 'metrico_get_snapshot',
    title: 'Get advisor snapshot',
    description:
      'Get a compact cross-domain marketing-advisor snapshot: Shopify commerce truth, profitability/contribution, paid-media pressure, dashboard signals, deterministic Metrico recommendations with lifecycle state and data quality, first-party storefront behavior including derived funnel understanding, and Product × Ads evidence. Start here for broad questions such as “how are we doing?”, “what changed?”, or “what needs attention?”. Drill down with the other tools before making entity-specific claims not present in the snapshot.',
    inputSchema: schema({
      days: paginationProperties.days,
      fresh: {
        type: 'boolean',
        description: 'Bypass Metrico intelligence/dashboard caches when true. Use sparingly.',
      },
      detail: {
        enum: ['brief', 'full'],
        description: 'brief (default) leaves out daily series and long lists to stay small; full returns everything.',
      },
    }),
    outputSchema: objectOutputSchema,
    annotations: readAnnotations,
  },
  {
    name: 'metrico_search',
    title: 'Search Metrico business evidence',
    description:
      'Search business entities and deterministic findings Metrico knows about by name, internal/external id, or matching aggregate evidence. Searches Shopify products/collections, entitled Meta/TikTok/Google Ads paid-media entities, Pixel landing pages and attribution sources, and Metrico recommendations; it deliberately excludes raw customer PII. Use it to resolve names before a detail call.',
    inputSchema: schema(
      {
        query: {
          type: 'string',
          minLength: 1,
          maxLength: 300,
          description: 'Name, identifier, or aggregate evidence phrase.',
        },
        entityTypes: {
          type: 'array',
          items: { enum: advisorEntityTypes },
          uniqueItems: true,
          maxItems: advisorEntityTypes.length,
        },
        days: paginationProperties.days,
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      ['query'],
    ),
    outputSchema: objectOutputSchema,
    annotations: readAnnotations,
  },
  {
    name: 'metrico_get_commerce',
    title: 'Read Shopify commerce intelligence',
    description:
      'Read Metrico’s Shopify-grounded commerce intelligence. `overview` covers net sales of the orders placed (after discounts and returns, without VAT and shipping), average order value (product sales after discounts per order, before returns, without VAT and shipping, as Shopify counts it), refunds, discounts, customer mix, contribution and MER (those net sales over ad spend, so it can be compared with a break-even ROAS). `orderValue` and `netOrderValue` are what customers paid, VAT and shipping included. ' +
      '`performance` returns the daily commerce/paid-media trend series. `products`/`product` expose product economics, while `product_leaderboard` returns store-wide product ranking/totals. `collections` lists collection analytics and `collection_detail` returns the current Shopify collection and paginated membership snapshot. `customers` returns the same overview as `metrico_get_customers` (new vs returning, repeat rate); use that tool for cohorts and breakdowns. `inventory` exposes its analytical read model. A product amount can be null: `unknownReasons` names why (MISSING_COST, TAX_NOT_READ for order lines whose VAT was not read from Shopify, UNREADABLE_LINES for order lines whose discounts or refund cannot be read, RECALCULATING while stored profit is rebuilt), and `unknownRevenueLines` counts the unreadable lines. Shopify remains the commerce source of truth.',
    inputSchema: schema(
      {
        surface: {
          enum: [
            'overview',
            'performance',
            'products',
            'product',
            'product_leaderboard',
            'collections',
            'collection_detail',
            'customers',
            'inventory',
          ],
        },
        entityId: {
          type: 'string',
          format: 'uuid',
          description: 'Required for surface=product or collection_detail.',
        },
        sort: {
          enum: ['REVENUE', 'CONTRIBUTION', 'MARGIN_LOW', 'MARGIN_HIGH'],
          description:
            'Only for surface=product_leaderboard. Defaults to REVENUE. MARGIN_LOW lists the lowest-margin products first; a product whose cost is missing, whose lines cannot be read or whose profit is being recalculated has an Unknown margin and always comes last, never as 0.',
        },
        ...paginationProperties,
      },
      ['surface'],
    ),
    outputSchema: objectOutputSchema,
    annotations: readAnnotations,
  },
  {
    name: 'metrico_get_paid_media',
    title: 'Read paid-media intelligence',
    description:
      'Read provider-reported paid-media evidence through Metrico’s normalized provider layer while preserving the store plan’s selected advertising-channel entitlement. `overview`, `list`, and `detail` support Meta, TikTok, and Google Ads according to returned capabilities. The generic hierarchy is Campaign → Group → Ad; provider capabilities label Meta groups as Ad Sets, TikTok/normal Google groups as Ad Groups, and Google Performance Max groups as Asset Groups. Meta-only `ad_exposure_list` and `ad_exposure_detail` add its specialized reverse mapping view. Google conversion value/ROAS remain provider attribution, PMax does not fabricate ads, and asset-level delivery metrics/reach remain unavailable unless Google supplies trustworthy evidence. Provider conversion/value metrics are not Shopify purchase truth.',
    inputSchema: schema(
      {
        provider: { enum: ['META', 'TIKTOK', 'GOOGLE_ADS'] },
        action: { enum: ['overview', 'list', 'detail', 'ad_exposure_list', 'ad_exposure_detail'] },
        level: {
          enum: ['CAMPAIGN', 'GROUP', 'AD', 'CREATIVE'],
          description: 'Required for action=list or detail.',
        },
        entityId: {
          type: 'string',
          description: 'Metrico internal entity id. Required for detail or ad_exposure_detail.',
        },
        ...paginationProperties,
      },
      ['provider', 'action'],
    ),
    outputSchema: objectOutputSchema,
    annotations: readAnnotations,
  },
  {
    name: 'metrico_get_storefront',
    title: 'Read first-party storefront behavior',
    description:
      'Read Metrico Pixel first-party observed behavior. `overview` includes the same derived cart abandonment, checkout abandonment, largest valid funnel drop, change points and methodology used by the Metrico HTTP UI. `products`, `collections`, and `landing_pages` provide aggregate entity behavior. Observed behavior identifies where the funnel changes, not why it changed. Owner/admin-only Pixel operational health is intentionally not exposed by the generic store-scoped MCP token.',
    inputSchema: schema(
      {
        surface: { enum: ['overview', 'products', 'collections', 'landing_pages'] },
        ...paginationProperties,
      },
      ['surface'],
    ),
    outputSchema: objectOutputSchema,
    annotations: readAnnotations,
  },
  {
    name: 'metrico_get_attribution',
    title: 'Read first-party attribution evidence',
    description:
      'Read Metrico first-party attribution and aggregate journey evidence separately from provider attribution. Sources and Meta-ad evidence follow the standard Pixel analytics entitlement; aggregate paths and PRODUCT/COLLECTION mapping evidence preserve Metrico’s Pro advanced-attribution entitlement. Raw visitor/session journeys are intentionally not exposed through MCP.',
    inputSchema: schema(
      {
        surface: { enum: ['sources', 'meta_ads', 'paths', 'mappings'] },
        targetType: {
          enum: ['PRODUCT', 'COLLECTION'],
          description: 'Required for surface=mappings.',
        },
        ...paginationProperties,
      },
      ['surface'],
    ),
    outputSchema: objectOutputSchema,
    annotations: readAnnotations,
  },
  {
    name: 'metrico_get_product_ads',
    title: 'Read Product × Ads evidence',
    description:
      'Read the product-centric cross-domain connection between Shopify product economics and canonical mapped paid-media exposure. Optionally scope to Meta, TikTok, Google Ads, or ALL; A plan with a channel limit is constrained to its selected channel by the canonical unified advertising scope (no plan has one today). Returns mapping confidence/coverage, mapped vs shared/unmapped spend, contribution after mapped ads, and methodology. Google mappings are emitted only from deterministic Shopify-owned final URLs; PMax/Shopping shared spend is not guessed or divided across products. Never allocate shared/multi-product spend as if it were exact.',
    inputSchema: schema(
      {
        provider: {
          enum: ['ALL', 'META', 'TIKTOK', 'GOOGLE_ADS'],
          description:
            'Optional provider scope. Defaults to ALL, subject to the store plan entitlement.',
        },
        action: { enum: ['list', 'detail'] },
        productId: { type: 'string', format: 'uuid', description: 'Required for detail.' },
        ...paginationProperties,
      },
      ['action'],
    ),
    outputSchema: objectOutputSchema,
    annotations: readAnnotations,
  },
  {
    name: 'metrico_get_delivery',
    title: 'Read delivery outcomes',
    description:
      'Read how orders were fulfilled and, with a connected courier (Bosta), what happened to them: status funnel, delivery rate, return-to-origin and post-delivery return rates over orders with a final outcome, average delivery days, outcomes by region and by product (small samples are labelled), cash on delivery still with the courier per currency, and shipments not yet matched to an order. Without a courier the courier fields say a courier is needed; they are never zero. Rates are fractions from 0 to 1 and every rate states how many orders it is of. The courier does not report refusals separately from other returns, so there is no refusal rate. Read-only.',
    inputSchema: schema({ days: paginationProperties.days }, []),
    outputSchema: objectOutputSchema,
    annotations: readAnnotations,
  },
  {
    name: 'metrico_get_data_quality',
    title: 'Check data quality',
    description:
      'Read everything that makes the store’s numbers less trustworthy before answering: missing product costs, unknown or estimated payment fees, unknown shipping cost, stale or paused syncs, unavailable exchange rates, provider capability gaps, courier drift, and orders with no region. Each item has an area, severity, count affected, money affected only where known (null means Unknown, never zero) and where to fix it. Each area has a 0 to 100 trust score (100 minus 40 per critical and 20 per warning item); an area whose source could not be read is Unavailable with its reason, never clean. Check this first when a number looks Partial or Unknown. Read-only.',
    inputSchema: schema({ days: paginationProperties.days }, []),
    outputSchema: objectOutputSchema,
    annotations: readAnnotations,
  },
  {
    name: 'metrico_get_recommendations',
    title: 'Read Metrico recommendations',
    description:
      'Get Metrico deterministic recommendations with the finding, affected entity, measured values, current/comparison period, explicit rule threshold crossed, suggested action, lifecycle state, attribution source/limitations and diagnostic data-quality context. No probability or confidence grade is implied. Use this for “what should I do?” and “why did Metrico flag this?” questions. Recommendations are advice only; MCP cannot execute the suggested action.',
    inputSchema: schema({ fresh: { type: 'boolean' } }),
    outputSchema: objectOutputSchema,
    annotations: readAnnotations,
  },
  {
    name: 'metrico_get_decision_settings',
    title: 'Read Metrico decision settings',
    description:
      'Read the merchant settings that shape Metrico deterministic decision rules without changing them. Returns the existing intelligence settings plus inventory-planning inputs such as restock lead time and low-stock threshold. Use this to explain why inventory-aware recommendations behave as they do.',
    inputSchema: schema({}),
    outputSchema: objectOutputSchema,
    annotations: readAnnotations,
  },
  {
    name: 'metrico_get_report',
    title: 'Read historical Metrico report',
    description:
      'Get a historical current-vs-comparison analytical report with commerce/advertising overview and plan-limited deterministic intelligence context, including recommendation lifecycle state, for a chosen day window. Use for retrospective questions, trend explanation and period comparisons.',
    inputSchema: schema({
      days: paginationProperties.days,
      fresh: { type: 'boolean' },
    }),
    outputSchema: objectOutputSchema,
    annotations: readAnnotations,
  },
];

/** What `tools/list` publishes: one tool per question, each saying its value states and courier behaviour. */
export const MCP_TOOLS: readonly McpToolDefinition[] = RAW_MCP_TOOLS.filter(
  (tool) => !UNLISTED_LEGACY_TOOLS.has(tool.name),
).map((tool) => ({ ...tool, description: describeWithGuidance(tool.name, tool.description) }));

const contextInput = z.object({}).strict();
const deliveryInput = z.object({ days }).strict();
const snapshotInput = z.object({ days, fresh, detail: z.enum(['brief', 'full']).optional() }).strict();

/** The default snapshot answer: the same facts without the day-by-day series, the long knowledge block and the dashboard lists. */
export function slimSnapshot(raw: unknown): unknown {
  const drop = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(drop);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([key]) => key !== 'series').map(([key, v]) => [key, drop(v)]));
    }
    return value;
  };
  const snapshot = drop(raw) as Record<string, unknown>;
  const context = snapshot.context && typeof snapshot.context === 'object' ? { ...(snapshot.context as Record<string, unknown>) } : null;
  if (context) delete context.knowledge;
  const { dashboardSections: _dashboard, ...rest } = snapshot;
  void _dashboard;
  return {
    ...rest,
    ...(context ? { context } : {}),
    detail: 'brief',
    left_out: 'Daily series, the knowledge block and dashboard lists. Ask for detail=full, or use metrico_get_daily_brief, metrico_get_changes, metrico_get_commerce and metrico_get_inventory.',
  };
}
const searchInput = z
  .object({
    query: z.string().trim().min(1).max(300),
    entityTypes: z.array(z.enum(advisorEntityTypes)).max(advisorEntityTypes.length).optional(),
    days,
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();
const commerceInput = z
  .object({
    surface: z.enum([
      'overview',
      'performance',
      'products',
      'product',
      'product_leaderboard',
      'collections',
      'collection_detail',
      'customers',
      'inventory',
    ]),
    entityId: z.string().uuid().optional(),
    days,
    page,
    limit,
    sort: z.enum(['REVENUE', 'CONTRIBUTION', 'MARGIN_LOW', 'MARGIN_HIGH']).optional(),
  })
  .strict();
const paidMediaInput = z
  .object({
    provider: z.enum(['META', 'TIKTOK', 'GOOGLE_ADS']),
    action: z.enum(['overview', 'list', 'detail', 'ad_exposure_list', 'ad_exposure_detail']),
    level: z.enum(['CAMPAIGN', 'GROUP', 'AD', 'CREATIVE']).optional(),
    entityId: z.string().min(1).max(256).optional(),
    days,
    page,
    limit,
  })
  .strict();
const storefrontInput = z
  .object({
    surface: z.enum(['overview', 'products', 'collections', 'landing_pages']),
    days,
    page,
    limit,
  })
  .strict();
const attributionInput = z
  .object({
    surface: z.enum(['sources', 'meta_ads', 'paths', 'mappings']),
    targetType: z.enum(['PRODUCT', 'COLLECTION']).optional(),
    days,
    page,
    limit,
  })
  .strict();
const productAdsInput = z
  .object({
    provider: z.enum(['ALL', 'META', 'TIKTOK', 'GOOGLE_ADS']).optional(),
    action: z.enum(['list', 'detail']),
    productId: z.string().uuid().optional(),
    days,
    page,
    limit,
  })
  .strict();
const recommendationInput = z.object({ fresh }).strict();
const decisionSettingsInput = z.object({}).strict();
const reportInput = z.object({ days, fresh }).strict();

function required<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message);
  return value;
}

function requireMeta(provider: V1AdProvider, action: string) {
  if (provider !== 'META') {
    throw new Error(`${action} is currently supported only for provider=META`);
  }
}

export class McpToolExecutor {
  constructor(
    private readonly reads: AdvisorReadService = advisorReadService,
    private readonly billing: BillingService = billingService,
    private readonly recommendationLifecycle: RecommendationLifecycleService = recommendationLifecycleService,
    private readonly courierMode: { get(storeId: string): Promise<'none' | 'bosta'> } = courierModeService,
    private readonly flags: Pick<typeof featureFlagService, 'isEnabled'> = featureFlagService,
    private readonly salesBasis = readSalesBasis,
  ) {}

  async call(storeId: string, requestedName: string, rawArguments: unknown) {
    // An old stride_* name is answered by the tool that replaced it.
    const name = canonicalToolName(requestedName);
    if (COMMERCE_MCP_TOOLS.some((tool) => tool.name === name))
      return commerceMcpToolExecutor.call(storeId, name, rawArguments);
    if (BRAIN_MCP_TOOLS.some((tool) => tool.name === name)) return brainMcpToolExecutor.call(storeId, name, rawArguments);
    if (moneyMcpToolExecutor.has(name)) return moneyMcpToolExecutor.call(storeId, name, rawArguments);
    if (customersMcpToolExecutor.has(name)) return customersMcpToolExecutor.call(storeId, name, rawArguments);
    if (creativesMcpToolExecutor.has(name)) return creativesMcpToolExecutor.call(storeId, name, rawArguments);
    if (adsMcpToolExecutor.has(name)) return adsMcpToolExecutor.call(storeId, name, rawArguments);
    if (deliveryHealthMcpToolExecutor.has(name)) return deliveryHealthMcpToolExecutor.call(storeId, name, rawArguments);
    if (healthScoreMcpToolExecutor.has(name)) return healthScoreMcpToolExecutor.call(storeId, name, rawArguments);
    if (lostStuckMcpToolExecutor.has(name)) return lostStuckMcpToolExecutor.call(storeId, name, rawArguments);
    if (storefrontMcpToolExecutor.has(name)) return storefrontMcpToolExecutor.call(storeId, name, rawArguments);
    if (cancelledMcpToolExecutor.has(name)) return cancelledMcpToolExecutor.call(storeId, name, rawArguments);
    if (monthPaceMcpToolExecutor.has(name)) return monthPaceMcpToolExecutor.call(storeId, name, rawArguments);
    if (cashPlanMcpToolExecutor.has(name)) return cashPlanMcpToolExecutor.call(storeId, name, rawArguments);
    if (profitAndLossMcpToolExecutor.has(name)) return profitAndLossMcpToolExecutor.call(storeId, name, rawArguments);
    if (expensesMcpToolExecutor.has(name)) return expensesMcpToolExecutor.call(storeId, name, rawArguments);
    if (explainMcpToolExecutor.has(name)) return explainMcpToolExecutor.call(storeId, name, rawArguments);
    if (needsAttentionMcpToolExecutor.has(name)) return needsAttentionMcpToolExecutor.call(storeId, name, rawArguments);
    if (whatIfMcpToolExecutor.has(name)) return whatIfMcpToolExecutor.call(storeId, name, rawArguments);
    if (guardrailsMcpToolExecutor.has(name)) return guardrailsMcpToolExecutor.call(storeId, name, rawArguments);
    if (priceChangesMcpToolExecutor.has(name)) return priceChangesMcpToolExecutor.call(storeId, name, rawArguments);
    if (inventoryMcpToolExecutor.has(name)) return inventoryMcpToolExecutor.call(storeId, name, rawArguments);
    if (brainCoverageMcpToolExecutor.has(name)) return brainCoverageMcpToolExecutor.call(storeId, name, rawArguments);
    const args = rawArguments ?? {};
    switch (name) {
      case 'metrico_start_here': {
        contextInput.parse(args);
        const [context, courierMode, expenses, cashForecast] = await Promise.all([
          this.reads.context(storeId),
          this.courierMode.get(storeId),
          this.flags.isEnabled(storeId, 'expenses'),
          this.flags.isEnabled(storeId, 'cash-forecast'),
        ]);
        return {
          store: context.store,
          integrations: context.integrations,
          courierMode,
          rules: START_HERE_RULES,
          nextSteps: nextSteps(courierMode, { expenses, cashForecast }),
        };
      }
      case 'metrico_get_context':
        contextInput.parse(args);
        return this.reads.context(storeId);
      case 'metrico_get_snapshot':
      {
        const { detail, ...input } = snapshotInput.parse(args);
        const [read, basis] = await Promise.all([this.reads.snapshot(storeId, input), this.salesBasis(storeId)]);
        const snapshot = { ...read, overview: overviewForAi(read.overview, basis) };
        return detail === 'full' ? snapshot : slimSnapshot(snapshot);
      }
      case 'metrico_search': {
        const input = searchInput.parse(args);
        const requested = input.entityTypes?.length ? input.entityTypes : [...advisorEntityTypes];
        const needsPaidMedia = requested.some((type) => paidMediaSearchTypes.has(type));
        if (!needsPaidMedia) return this.reads.search(storeId, input);

        const plan = await this.billing.requireActive(storeId);
        let allowedProviders: V1AdProvider[];
        let blockedProviders: Array<{ provider: V1AdProvider; code: string; message: string }>;

        if (plan.entitlements.maxAdChannels === null) {
          allowedProviders = [...paidMediaProviders];
          blockedProviders = [];
        } else {
          const selected = plan.essentialsAdProvider as V1AdProvider | null;
          if (selected) {
            allowedProviders = paidMediaProviders.filter((provider) => provider === selected);
            blockedProviders = paidMediaProviders
              .filter((provider) => provider !== selected)
              .map((provider) => ({
                provider,
                code: 'PLAN_AD_CHANNEL_LIMIT',
                message:
                  'Essentials includes one advertising channel. Choose the existing channel or upgrade to Pro.',
              }));
          } else {
            const providerChecks = await Promise.all(
              paidMediaProviders.map(async (provider) => {
                try {
                  await this.billing.requireAdProviderReadOnly(storeId, provider);
                  return { provider, allowed: true as const };
                } catch (error) {
                  if (!providerAccessBlock(error)) throw error;
                  return {
                    provider,
                    allowed: false as const,
                    code: error.code,
                    message: error.message,
                  };
                }
              }),
            );
            allowedProviders = providerChecks
              .filter((check) => check.allowed)
              .map((check) => check.provider);
            blockedProviders = providerChecks
              .filter((check) => !check.allowed)
              .map((check) => ({
                provider: check.provider,
                code: check.code,
                message: check.message,
              }));
          }
        }

        const result = await this.reads.search(storeId, {
          ...input,
          paidMediaProviders: allowedProviders,
        });
        return {
          ...result,
          paidMediaAccess: { allowedProviders, blockedProviders },
        };
      }
      case 'metrico_get_commerce': {
        const input = commerceInput.parse(args);
        if (input.surface === 'overview') {
          const [overview, basis] = await Promise.all([this.reads.overview(storeId, input.days), this.salesBasis(storeId)]);
          return overviewForAi(overview, basis);
        }
        if (input.surface === 'performance') return this.reads.performance(storeId, input.days);
        if (input.surface === 'products') return this.reads.products(storeId, input);
        if (input.surface === 'product') {
          return this.reads.product(
            storeId,
            required(input.entityId, 'entityId is required for surface=product'),
            input.days,
          );
        }
        if (input.surface === 'product_leaderboard') {
          return this.reads.productLeaderboard(storeId, input);
        }
        if (input.surface === 'collections') return this.reads.collections(storeId, input);
        if (input.surface === 'collection_detail') {
          return this.reads.collectionDetail(
            storeId,
            required(input.entityId, 'entityId is required for surface=collection_detail'),
            input,
          );
        }
        // The same read as metrico_get_customers and the Customers screen, so the numbers are identical.
        if (input.surface === 'customers') return customersMcpToolExecutor.call(storeId, 'metrico_get_customers', { view: 'overview', days: input.days });
        return this.reads.inventory(storeId, input);
      }
      case 'metrico_get_paid_media': {
        const input = paidMediaInput.parse(args);
        let detailEntityId: string | undefined;
        let level: 'CAMPAIGN' | 'GROUP' | 'AD' | 'CREATIVE' | undefined;

        if (input.action === 'ad_exposure_list' || input.action === 'ad_exposure_detail') {
          requireMeta(input.provider, input.action);
          if (input.action === 'ad_exposure_detail') {
            detailEntityId = required(
              input.entityId,
              'entityId is required for ad_exposure_detail',
            );
          }
        } else if (input.action === 'list' || input.action === 'detail') {
          level = required(input.level, 'level is required for paid-media list/detail');
          if (input.action === 'detail') {
            detailEntityId = required(input.entityId, 'entityId is required for paid-media detail');
          }
        }

        await this.billing.requireAdProviderReadOnly(storeId, input.provider);

        if (input.action === 'ad_exposure_list') {
          return this.reads.adExposureList(storeId, input);
        }
        if (input.action === 'ad_exposure_detail') {
          return this.reads.adExposureDetail(storeId, detailEntityId!, input.days);
        }
        if (input.action === 'overview') {
          return this.reads.paidMediaOverview(storeId, input.provider, input.days);
        }
        if (input.action === 'list') {
          return this.reads.paidMediaList(storeId, input.provider, level!, input);
        }
        return this.reads.paidMediaDetail(
          storeId,
          input.provider,
          level!,
          detailEntityId!,
          input.days,
        );
      }
      case 'metrico_get_storefront': {
        const input = storefrontInput.parse(args);
        if (input.surface === 'overview') {
          return this.reads.storefrontOverview(storeId, input.days);
        }
        if (input.surface === 'products') return this.reads.storefrontProducts(storeId, input);
        if (input.surface === 'collections') {
          return this.reads.storefrontCollections(storeId, input);
        }
        return this.reads.storefrontLandingPages(storeId, input);
      }
      case 'metrico_get_attribution': {
        const input = attributionInput.parse(args);
        if (input.surface === 'sources') return this.reads.attributionSources(storeId, input);
        if (input.surface === 'meta_ads') return this.reads.attributionMetaAds(storeId, input);
        if (input.surface === 'mappings') {
          const targetType = required(
            input.targetType,
            'targetType is required for surface=mappings',
          );
          await this.billing.requireEntitlement(storeId, 'ADVANCED_ATTRIBUTION');
          return this.reads.attributionMappings(storeId, targetType, input);
        }
        await this.billing.requireEntitlement(storeId, 'ADVANCED_ATTRIBUTION');
        return this.reads.attributionPaths(storeId, input);
      }
      case 'metrico_get_product_ads': {
        const input = productAdsInput.parse(args);
        if (input.action === 'list') return this.reads.productAdsList(storeId, input);
        return this.reads.productAdsDetail(
          storeId,
          required(input.productId, 'productId is required for detail'),
          input.days,
          input.provider ?? 'ALL',
        );
      }
      case 'metrico_get_data_quality':
        return dataQualityService.read(storeId, deliveryInput.parse(args).days ?? 30);
      case 'metrico_get_delivery': {
        const input = deliveryInput.parse(args);
        return deliveryService.overview(storeId, { days: input.days ?? 30 });
      }
      case 'metrico_get_recommendations':
        return this.reads.recommendations(storeId, recommendationInput.parse(args));
      case 'metrico_get_decision_settings': {
        decisionSettingsInput.parse(args);
        const [intelligence, inventoryPlanning] = await Promise.all([
          this.reads.intelligenceSettings(storeId),
          this.reads.inventoryPlanningSettings(storeId),
        ]);
        return { intelligence, inventoryPlanning };
      }
      case 'metrico_get_report': {
        const input = reportInput.parse(args);
        const [report, plan] = await Promise.all([
          this.reads.report(storeId, input),
          this.billing.requireActive(storeId),
        ]);
        const recommendationLimit = Math.max(
          1,
          Number(plan.entitlements.recommendationLimit ?? 10),
        );
        const intelligence = report.sections.intelligence;
        if (!intelligence.available) return report;
        const recommendations = await this.recommendationLifecycle.attach(
          storeId,
          currentRecommendations(intelligence.data.recommendations).slice(0, recommendationLimit),
        );
        return {
          ...report,
          sections: {
            ...report.sections,
            intelligence: {
              ...intelligence,
              data: {
                ...intelligence.data,
                recommendations,
                entitlement: { recommendationLimit },
              },
            },
          },
        };
      }
      default:
        throw new Error(`Unknown Metrico MCP tool: ${name}`);
    }
  }
}

export const mcpToolExecutor = new McpToolExecutor();
