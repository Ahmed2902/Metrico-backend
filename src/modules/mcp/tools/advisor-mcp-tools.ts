import { z } from 'zod';

import type { Metric } from '../../analytics-core/index.js';
import { advisorReadService, brainService } from '../../business-knowledge/index.js';
import { moneyService } from '../../business-performance/index.js';
import { memoryService } from '../../memory/index.js';
import { mcpToolExecutor } from './mcp-tools.js';
import { type MemoryToolDefinition } from './memory-mcp-tools.js';

/**
 * Composite advisor tools: one call answers a whole working question (today's brief, what to do next, what changed, which
 * product or campaign to scale or cut, where the month is heading, how this compares with the store's own history). They only
 * read, reuse the same reads as the other tools, and never turn an unknown into 0: a part that cannot be read says why.
 */
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const daysProp = { type: 'integer', minimum: 1, maximum: 90, description: 'Window in days. Defaults to 7.' };

export const ADVISOR_MCP_TOOLS: readonly MemoryToolDefinition[] = [
  {
    name: 'metrico_get_daily_brief',
    title: 'Get the daily brief',
    description:
      'The one-page start of the day: headline numbers against the period before, what needs attention, the top recommendations, where the month is heading, the health score, data freshness and any saved decisions whose result is due. Call this first for “how are we doing?” or “what should I do today?”, then drill down. Every part says if it could not be read; a missing figure is null with a reason, never 0. Read-only.',
    inputSchema: { type: 'object', properties: { days: daysProp }, additionalProperties: false },
    outputSchema,
    annotations,
  },
  {
    name: 'metrico_get_action_queue',
    title: 'Get the ranked action queue',
    description:
      'A single ranked to-do list for the store: priced recommendations first (cut, scale, fix tracking, fill in costs), then operational problems, products to restock, and saved decisions due for a result check. Each item says what to do, for which product or campaign, why, and the money at stake when Metrico can price it (null when not). Advice only: Metrico cannot change anything on an ad platform or in Shopify. Read-only.',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Defaults to 10.' } }, additionalProperties: false },
    outputSchema,
    annotations,
  },
  {
    name: 'metrico_get_changes',
    title: 'What changed and why',
    description:
      'What moved against the previous period, with the drivers ranked: revenue split into orders and average order value, ad spend and blended return, refunds and discounts, plus the products whose sales moved most. States measured differences only; it does not claim a cause it cannot prove. A figure that is unknown stays null. Read-only.',
    inputSchema: { type: 'object', properties: { days: daysProp }, additionalProperties: false },
    outputSchema,
    annotations,
  },
  {
    name: 'metrico_get_verdicts',
    title: 'Scale, keep or cut verdicts',
    description:
      'One plain verdict per product and per ad campaign (Meta, TikTok and Google Ads) from fixed rules: products are RESTOCK, FIX_RETURNS, LOSING_MONEY, REVIEW_STALLED, STAR or OK; campaigns are SCALE, KEEP or CUT against the merchant’s target ROAS from the Brain (NEEDS_TARGET when none is set, LEARNING when spend is too small to judge, UNKNOWN when the provider gave no evidence). Campaign ROAS is provider-reported, not Shopify revenue. Each verdict lists the numbers and the rule behind it. Read-only.',
    inputSchema: {
      type: 'object',
      properties: { scope: { enum: ['all', 'products', 'campaigns'] }, days: { ...daysProp, description: 'Window in days. Defaults to 30.' }, limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Per scope. Defaults to 20.' } },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
  {
    name: 'metrico_get_forecast',
    title: 'Forecast',
    description:
      'Where the month is heading (sales, ad spend, contribution against the Brain targets) and which products will run out of stock, with days of cover. A projection, not a result; too early under 3 full days. Unknown inputs stay null. Read-only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema,
    annotations,
  },
  {
    name: 'metrico_get_benchmarks',
    title: 'Compare with the store’s own history and goals',
    description:
      'How this period compares with the store’s own best and average days, and how the store stands against the targets the merchant set in the Brain (margin, ROAS, monthly revenue), plus the best and worst campaigns by return. Only the store’s own history and goals, no industry averages. Read-only.',
    inputSchema: { type: 'object', properties: { days: { ...daysProp, description: 'Window in days. Defaults to 30.' } }, additionalProperties: false },
    outputSchema,
    annotations,
  },
];

export const ADVISOR_TOOL_NAMES: ReadonlySet<string> = new Set(ADVISOR_MCP_TOOLS.map((tool) => tool.name));

type Part<T = unknown> = { available: true; data: T } | { available: false; reason: string };
async function part<T>(read: () => Promise<T>): Promise<Part<T>> {
  try {
    return { available: true, data: await read() };
  } catch (error) {
    return { available: false, reason: error instanceof Error ? error.message.slice(0, 200) : 'Could not be read' };
  }
}

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const round = (value: number | null, digits = 2) => (value === null ? null : Math.round(value * 10 ** digits) / 10 ** digits);
export const brief = (metric: Metric | undefined) =>
  metric ? { value: metric.state === 'UNKNOWN' ? null : metric.value, previous: metric.previous, changePct: round(metric.change?.percent ?? null, 1), state: metric.state, goodWhen: metric.goodWhen } : null;

async function overviewMetrics(storeId: string, days: number) {
  const overview = await advisorReadService.overview(storeId, days);
  return { overview, metrics: overview.metrics, currency: overview.currency };
}

export const daysInput = z.object({ days: z.number().int().min(1).max(90).optional() }).strict();
const queueInput = z.object({ limit: z.number().int().min(1).max(20).optional() }).strict();
const verdictInput = z.object({ scope: z.enum(['all', 'products', 'campaigns']).optional(), days: z.number().int().min(1).max(90).optional(), limit: z.number().int().min(1).max(50).optional() }).strict();

const PROVIDERS = ['META', 'TIKTOK', 'GOOGLE_ADS'] as const;
export const MIN_CAMPAIGN_SPEND = 20;
export const SCALE_ABOVE = 1.2;
export const CUT_BELOW = 0.8;

/** Pure rule: provider ROAS against the merchant's target. Exported for tests. */
export function campaignVerdict(input: { spend: number | null; roas: number | null; targetRoas: number | null; evidence: boolean }) {
  if (!input.evidence) return { verdict: 'UNKNOWN', rule: 'The provider gave no evidence for this window.' };
  if (input.spend === null || input.spend < MIN_CAMPAIGN_SPEND) return { verdict: 'LEARNING', rule: `Spend is under ${MIN_CAMPAIGN_SPEND}; too little to judge.` };
  if (input.roas === null) return { verdict: 'UNKNOWN', rule: 'The provider reported spend but no conversion value.' };
  if (input.targetRoas === null) return { verdict: 'NEEDS_TARGET', rule: 'Set a target ROAS in the Brain so scale and cut can be judged.' };
  if (input.roas >= input.targetRoas * SCALE_ABOVE) return { verdict: 'SCALE', rule: `ROAS is at least ${SCALE_ABOVE}× the target ${input.targetRoas}.` };
  if (input.roas < input.targetRoas * CUT_BELOW) return { verdict: 'CUT', rule: `ROAS is under ${CUT_BELOW}× the target ${input.targetRoas}.` };
  return { verdict: 'KEEP', rule: 'ROAS is within the band around the target.' };
}

/** Pure rule for a product row of the product list. Exported for tests. */
export function productVerdict(input: { advice: string | null; contribution: number | null; marginPct: number | null; targetMarginPct: number | null; soldUnits: number }) {
  if (input.advice === 'RESTOCK') return { verdict: 'RESTOCK', rule: 'Out of stock.' };
  if (input.contribution !== null && input.contribution < 0) return { verdict: 'LOSING_MONEY', rule: 'Contribution before ads is negative.' };
  if (input.advice === 'RESTOCK_SOON') return { verdict: 'RESTOCK', rule: 'Stock is low at the current pace.' };
  if (input.advice === 'CHECK_RETURNS') return { verdict: 'FIX_RETURNS', rule: 'Return rate is well above the store’s own.' };
  if (input.advice === 'REVIEW_STALLED') return { verdict: 'REVIEW_STALLED', rule: 'Sold in the period before, nothing in this one.' };
  if (input.soldUnits > 0 && input.marginPct !== null && input.targetMarginPct !== null && input.marginPct >= input.targetMarginPct) return { verdict: 'STAR', rule: `Margin ${round(input.marginPct, 1)}% meets the target ${input.targetMarginPct}%.` };
  return { verdict: 'OK', rule: 'Nothing flagged.' };
}

async function targetsFromBrain(storeId: string) {
  const brain = await brainService.read(storeId);
  const goals = (brain.sections as unknown as Record<string, { value?: Record<string, unknown> }>).GOALS?.value ?? {};
  return { targetRoas: num(goals.targetRoas), targetMarginPercent: num(goals.targetMarginPercent), monthlyRevenueTarget: num(goals.monthlyRevenueTarget) };
}

async function productRows(storeId: string, days: number, limit: number) {
  const list = await advisorReadService.productLeaderboard(storeId, { days, limit: 100 } as never);
  const items = (list as unknown as { items: Array<Record<string, any>> }).items; // eslint-disable-line @typescript-eslint/no-explicit-any
  return items.slice(0, Math.max(limit, 100));
}

async function campaignRows(storeId: string, days: number) {
  const rows = await Promise.all(
    PROVIDERS.map(async (provider) => {
      try {
        const list = await advisorReadService.paidMediaList(storeId, provider, 'CAMPAIGN', { days, page: 1, limit: 100 });
        return (list as unknown as { items: Array<Record<string, any>> }).items.map((entry) => ({ provider, entry })); // eslint-disable-line @typescript-eslint/no-explicit-any
      } catch {
        return [];
      }
    }),
  );
  return rows.flat();
}

export async function callAdvisorTool(storeId: string, name: string, args: unknown) {
  switch (name) {
    case 'metrico_get_daily_brief': {
      const days = daysInput.parse(args ?? {}).days ?? 7;
      const [headline, attention, recommendations, pace, health, due] = await Promise.all([
        part(async () => {
          const { overview, metrics, currency } = await overviewMetrics(storeId, days);
          // Profit is Money's own, over the same days, so this never says another profit than the Money screen.
          const { from, to } = overview.window.current;
          const money = await moneyService.read(storeId, { from, to, days, groupBy: 'month', compare: true });
          const profit: Record<string, Metric> = money.metrics;
          return { days, period: { from, to }, currency, salesCountedOn: money.revenueBasis.applied === 'DELIVERED' ? 'DELIVERY' : 'ORDER', netProfit: brief(profit.netProfit), revenue: brief(metrics.revenue), orders: brief(metrics.orders), aov: brief(metrics.aov), refunds: brief(metrics.refunds), adSpend: brief(metrics.adSpend), blendedRoas: brief(metrics.blendedRoas), contributionAfterAds: brief(profit.contributionAfterAds) };
        }),
        part(() => mcpToolExecutor.call(storeId, 'metrico_get_needs_attention', {})),
        part(() => mcpToolExecutor.call(storeId, 'metrico_get_top_recommendations', { limit: 3 })),
        part(() => mcpToolExecutor.call(storeId, 'metrico_get_month_pace', {})),
        part(() => mcpToolExecutor.call(storeId, 'metrico_get_health_score', {})),
        part(async () => {
          const today = new Date().toISOString().slice(0, 10);
          const { items } = await memoryService.list(storeId, { includeArchived: false, limit: 100, offset: 0, kind: 'DECISION' });
          return items.filter((item) => item.followUpOn !== null && item.followUpOn <= today).map((item) => ({ id: item.id, title: item.title, decidedOn: item.occurredOn, followUpOn: item.followUpOn }));
        }),
      ]);
      return { headline, needsAttention: attention, topRecommendations: recommendations, monthPace: pace, healthScore: health, decisionsDueForResult: due, next: 'Call metrico_get_action_queue for the ranked to-do list or metrico_get_changes for what moved.' };
    }
    case 'metrico_get_action_queue': {
      const limit = queueInput.parse(args ?? {}).limit ?? 10;
      const [recs, attention, products, due] = await Promise.all([
        part(() => mcpToolExecutor.call(storeId, 'metrico_get_top_recommendations', { limit: 10 })),
        part(() => mcpToolExecutor.call(storeId, 'metrico_get_needs_attention', {})),
        part(() => productRows(storeId, 30, 100)),
        part(async () => {
          const today = new Date().toISOString().slice(0, 10);
          const { items } = await memoryService.list(storeId, { includeArchived: false, limit: 100, offset: 0, kind: 'DECISION' });
          return items.filter((item) => item.followUpOn !== null && item.followUpOn <= today);
        }),
      ]);
      const queue: Array<{ source: string; action: string; subject: string | null; why: string; valueAtStake: unknown }> = [];
      if (recs.available) {
        const list = ((recs.data as { items?: unknown[] }).items ?? []) as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
        for (const rec of list) {
          const subject = rec.subject as { name?: string; label?: string; title?: string } | string | null | undefined;
          queue.push({
            source: 'RECOMMENDATION',
            action: String(rec.decision?.action ?? rec.title ?? 'REVIEW'),
            subject: typeof subject === 'string' ? subject : (subject?.name ?? subject?.label ?? subject?.title ?? null),
            why: String(rec.why ?? rec.title ?? ''),
            valueAtStake: rec.decision?.moneyAtStake ?? null,
          });
        }
      }
      if (attention.available) queue.push({ source: 'OPERATIONS', action: 'Open the problems listed under Home needs attention', subject: null, why: 'Open problems were found on Home.', valueAtStake: null });
      if (products.available) {
        for (const row of products.data.filter((r) => r.advice === 'RESTOCK' || r.advice === 'RESTOCK_SOON')) {
          queue.push({ source: 'STOCK', action: row.advice === 'RESTOCK' ? 'Restock now' : 'Restock soon', subject: row.product?.title ?? null, why: row.advice === 'RESTOCK' ? 'Out of stock.' : 'Stock is low at the current pace.', valueAtStake: null });
        }
      }
      if (due.available) for (const item of due.data) queue.push({ source: 'MEMORY', action: 'Record the outcome of a past decision against its goal', subject: item.title, why: `Follow-up was due ${item.followUpOn}.`, valueAtStake: null });
      return { generatedAt: new Date().toISOString(), items: queue.slice(0, limit).map((item, index) => ({ rank: index + 1, ...item })), total: queue.length, unavailableParts: [recs, attention, products, due].flatMap((p, i) => (p.available ? [] : [{ part: ['recommendations', 'operations', 'products', 'memory'][i], reason: p.reason }])) };
    }
    case 'metrico_get_changes': {
      const days = daysInput.parse(args ?? {}).days ?? 7;
      const { metrics, currency } = await overviewMetrics(storeId, days);
      const revenue = metrics.revenue;
      const orders = metrics.orders;
      const aov = metrics.aov;
      const drivers: Array<{ driver: string; effect: number | null; note: string }> = [];
      if (revenue && orders && aov && revenue.previous !== null && orders.previous !== null && aov.previous !== null && orders.value !== null && aov.value !== null) {
        const volume = (orders.value - orders.previous) * aov.previous;
        const price = (aov.value - aov.previous) * orders.value;
        drivers.push({ driver: 'More or fewer orders', effect: round(volume), note: `${orders.previous} → ${orders.value} orders at last period’s average order value` });
        drivers.push({ driver: 'Average order value', effect: round(price), note: `${round(aov.previous)} → ${round(aov.value)} per order` });
        // Sales are orders times their average value, less what went back: what is left of the difference is returns.
        if (revenue.value !== null) drivers.push({ driver: 'Returns', effect: round(revenue.value - revenue.previous - volume - price), note: 'More or less value sent back or refunded on these orders' });
      }
      drivers.sort((a, b) => Math.abs(b.effect ?? 0) - Math.abs(a.effect ?? 0));
      const movers = await part(() => mcpToolExecutor.call(storeId, 'metrico_get_sales_changes', { days: days >= 28 ? 28 : 7 }));
      return {
        days,
        currency,
        metrics: Object.fromEntries(Object.entries(metrics).map(([key, metric]) => [key, brief(metric)])),
        revenueDrivers: drivers,
        productMovers: movers,
        limits: 'Differences are measured, not proven causes. Ad spend and blended return come from provider spend and Shopify revenue; provider conversions are not Shopify purchases.',
      };
    }
    case 'metrico_get_verdicts': {
      const input = verdictInput.parse(args ?? {});
      const scope = input.scope ?? 'all';
      const days = input.days ?? 30;
      const limit = input.limit ?? 20;
      const targets = await part(() => targetsFromBrain(storeId));
      const target = targets.available ? targets.data : { targetRoas: null, targetMarginPercent: null, monthlyRevenueTarget: null };
      const products =
        scope === 'campaigns'
          ? null
          : await part(async () =>
              (await productRows(storeId, days, limit)).slice(0, limit).map((row) => ({
                productId: row.product?.id ?? null,
                title: row.product?.title ?? null,
                ...productVerdict({ advice: row.advice ?? null, contribution: num(row.current?.contributionBeforeAds), marginPct: num(row.current?.marginPct), targetMarginPct: target.targetMarginPercent, soldUnits: num(row.current?.soldUnits) ?? 0 }),
                numbers: { unitsSold: num(row.current?.soldUnits), netRevenue: num(row.current?.netProductRevenue), marginPct: num(row.current?.marginPct), stockAvailable: num(row.stock?.available), daysOfCover: num(row.stock?.daysOfCover) },
                // Why an amount above is null: a missing cost, an unreadable order line, or a profit being recalculated.
                unknownReasons: row.current?.unknownReasons ?? {},
              })),
            );
      const campaigns =
        scope === 'products'
          ? null
          : await part(async () =>
              (await campaignRows(storeId, days)).slice(0, limit * 3).map(({ provider, entry }) => {
                const spend = num(entry.current?.spend);
                const roas = num(entry.current?.providerRoas);
                return {
                  provider,
                  campaignId: entry.entity?.id ?? null,
                  name: entry.entity?.name ?? null,
                  currency: entry.currency ?? null,
                  ...campaignVerdict({ spend, roas, targetRoas: target.targetRoas, evidence: entry.current?.evidenceAvailable === true }),
                  numbers: { spend, providerRoas: roas, previousProviderRoas: num(entry.comparison?.providerRoas) },
                };
              }),
            );
      return { days, targets: target, products, campaigns, note: 'Campaign ROAS is provider-reported attribution, not Shopify revenue. Targets come from the Brain.' };
    }
    case 'metrico_get_forecast': {
      const [pace, products] = await Promise.all([part(() => mcpToolExecutor.call(storeId, 'metrico_get_month_pace', {})), part(() => productRows(storeId, 30, 100))]);
      const atRisk = products.available
        ? products.data
            .filter((row) => row.stock?.atRisk === true || (num(row.stock?.available) ?? 1) <= 0)
            .map((row) => ({ productId: row.product?.id ?? null, title: row.product?.title ?? null, available: num(row.stock?.available), daysOfCover: num(row.stock?.daysOfCover) }))
        : [];
      return { monthPace: pace, stockAtRisk: products.available ? { available: true, data: atRisk } : products };
    }
    case 'metrico_get_benchmarks': {
      const days = daysInput.parse(args ?? {}).days ?? 30;
      const [targets, metricsPart, campaigns, pace] = await Promise.all([
        part(() => targetsFromBrain(storeId)),
        part(() => overviewMetrics(storeId, days)),
        part(() => campaignRows(storeId, days)),
        part(() => mcpToolExecutor.call(storeId, 'metrico_get_month_pace', {})),
      ]);
      const history = metricsPart.available
        ? (() => {
            const series = ((metricsPart.data.metrics.revenue as unknown as { series?: { current?: Array<{ date: string; value: number | null }> } }).series?.current ?? []).filter((p) => p.value !== null) as Array<{ date: string; value: number }>;
            if (series.length === 0) return null;
            const sorted = [...series].sort((a, b) => b.value - a.value);
            return { bestDay: sorted[0], worstDay: sorted[sorted.length - 1], averageDay: round(series.reduce((s, p) => s + p.value, 0) / series.length), days: series.length };
          })()
        : null;
      const ranked = campaigns.available
        ? campaigns.data
            .map(({ provider, entry }) => ({ provider, name: entry.entity?.name ?? null, spend: num(entry.current?.spend), providerRoas: num(entry.current?.providerRoas) }))
            .filter((c) => c.providerRoas !== null && (c.spend ?? 0) >= MIN_CAMPAIGN_SPEND)
            .sort((a, b) => (b.providerRoas ?? 0) - (a.providerRoas ?? 0))
        : [];
      return {
        days,
        ownHistory: history,
        goals: targets,
        blendedRoasNow: metricsPart.available ? brief(metricsPart.data.metrics.blendedRoas) : null,
        monthPace: pace,
        campaigns: { best: ranked.slice(0, 3), worst: ranked.slice(-3).reverse() },
        note: 'Compared only with this store’s own history and its own goals. No industry averages.',
      };
    }
    default:
      throw new Error(`Unknown Metrico advisor tool: ${name}`);
  }
}
