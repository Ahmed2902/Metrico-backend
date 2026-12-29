import { customersService, ltvAdjusted, type CustomersService, type RetentionRead } from '../customers/index.js';
import { campaignsInStoreCurrency, unifiedAdvertisingListQuerySchema, unifiedPaidEntityService, type UnifiedPaidEntityService } from '../advertising/index.js';
import { guardrailsService, type GuardrailsService } from '../business-performance/index.js';
import type { FindingDraftSource, RecommendationDraft } from '../intelligence/index.js';
import { logger } from '../../lib/logger.js';
import { adviceTrustService, applyAdviceTrust, trackingUntrustedDraft, type AdviceTrustService } from './advice-trust.js';
import { lowRetentionDraft } from './campaign-retention-rules.js';
import { adsDecisionDrafts, type AdsWeek, type CampaignDecisionInput, type DecisionWindow } from './ads-decisions.js';
import { applyGuardrailLimits, type DailySpend } from './ads-decision-guardrails.js';
import { ADS_DECISION_CONFIG } from './ads-decision.config.js';
import type { AdsProvider } from './ads-labels.js';
import { AdsRepository } from './ads.repository.js';
import { breakEvenService, type BreakEvenService, type EntityBreakEven } from './break-even.service.js';

const MAX_PAGES = 5;
const DAY_MS = 86_400_000;
const dayStart = (date: string) => new Date(`${date}T00:00:00.000Z`);
const dayEnd = (date: string) => new Date(`${date}T23:59:59.999Z`);

interface LoaderDeps {
  entities: Pick<UnifiedPaidEntityService, 'list'>;
  breakEven: Pick<BreakEvenService, 'forEntities'>;
  stores: Pick<AdsRepository, 'storeSettings'>;
  retention: Pick<CustomersService, 'campaignRetention'>;
}

function ltvCampaign(retention: RetentionRead, campaignKey: string, spend: number, minNewCustomers: number) {
  const newCustomers = retention.campaigns.find((c) => c.campaign === campaignKey)?.newCustomersLast7Days ?? null;
  return ltvAdjusted(retention, campaignKey, { spend, newCustomers: newCustomers !== null && newCustomers >= minNewCustomers ? newCustomers : null });
}

/** The campaigns the decision rules judge, with the two weeks of results behind each (shared with the stock × ads rules, AHM-258). */
export interface CampaignDecisionInputs {
  inputs: CampaignDecisionInput[];
  window: DecisionWindow;
  /** The current week as store dates, the range ad spend per product is read for. */
  currentRange: { from: string; to: string };
  /** Ad spend a day over the current week, every campaign, store currency. */
  dailySpend: DailySpend;
}

/**
 * Reads the last two full 7-day weeks ending yesterday for every campaign and works out break-even and the credited result for each.
 * A campaign without a break-even or a currency is left out. A failed read throws.
 */
export async function loadCampaignDecisionInputs(storeId: string, now: Date, deps: Partial<LoaderDeps> = {}): Promise<CampaignDecisionInputs | null> {
  const entities = deps.entities ?? unifiedPaidEntityService;
  const breakEven = deps.breakEven ?? breakEvenService;
  const stores = deps.stores ?? new AdsRepository();
  const store = await stores.storeSettings(storeId);
  if (!store) return null;
  const asOf = new Date(now.getTime() - DAY_MS); // the window ends yesterday so both weeks are complete days
  const config = ADS_DECISION_CONFIG;

  const listed: Awaited<ReturnType<UnifiedPaidEntityService['list']>>['items'] = [];
  let window: Awaited<ReturnType<UnifiedPaidEntityService['list']>>['window'] | null = null;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const result = await entities.list(storeId, 'CAMPAIGN', unifiedAdvertisingListQuerySchema.parse({ days: config.windowDays, page, limit: 100 }), asOf);
    window = result.window;
    listed.push(...result.items);
    if (page * 100 >= result.pagination.total) break;
  }
  if (!window || listed.length === 0) return null;
  const items = await campaignsInStoreCurrency(listed, store.currencyCode, { current: window.current, comparison: window.comparison }, now);

  const inputsOf = (period: 'current' | 'comparison') =>
    items.map((entry) => ({
      id: entry.entity.id,
      providerEntityId: entry.entity.providerEntityId,
      provider: entry.entity.account.provider as AdsProvider,
      currency: entry.currency,
      spend: entry[period].spend,
      accountSpend: entry.accountSpend?.[period],
      providerRoas: entry[period].providerRoas,
    }));
  const [currentBe, previousBe] = await Promise.all([
    breakEven.forEntities(storeId, 'CAMPAIGN', inputsOf('current'), window.current),
    breakEven.forEntities(storeId, 'CAMPAIGN', inputsOf('comparison'), window.comparison),
  ]);

  const totalSpend = items.reduce((sum, entry) => sum + (entry.currency === store.currencyCode ? (entry.current.spend ?? 0) : 0), 0);
  const byProvider: Record<string, number> = {};
  for (const entry of items) {
    if (entry.currency !== store.currencyCode) continue;
    const provider = entry.entity.account.provider;
    byProvider[provider] = (byProvider[provider] ?? 0) + (entry.current.spend ?? 0) / config.windowDays;
  }
  const decisionWindow: DecisionWindow = {
    now,
    currentStart: dayStart(window.current.from),
    currentEnd: dayEnd(window.current.to),
    previousStart: dayStart(window.comparison.from),
    previousEnd: dayEnd(window.comparison.to),
  };

  const week = (period: 'current' | 'comparison', entry: (typeof items)[number], be: EntityBreakEven | undefined, range: { from: string; to: string }): AdsWeek | null => {
    if (!be) return null;
    return {
      from: range.from,
      to: range.to,
      spend: entry[period].spend ?? 0,
      impressions: entry[period].impressions ?? 0,
      clicks: entry[period].clicks ?? null,
      providerRoas: entry[period].providerRoas,
      providerConversions: entry[period].providerConversions,
      attributed: be.attributed,
    };
  };

  // What the customers each campaign won do after the first order. A failed read leaves the line out, never the decisions.
  let retention: RetentionRead | null = null;
  try {
    retention = await (deps.retention ?? customersService).campaignRetention(storeId);
  } catch (error) {
    logger.warn({ err: error, storeId }, 'Campaign retention not read; decisions carry no customer line');
  }
  const EVIDENCE_PROVIDER: Record<AdsProvider, string> = { META: 'META', TIKTOK: 'TIKTOK', GOOGLE_ADS: 'GOOGLE' };
  const MIN_NEW_CUSTOMERS_FOR_COST = 5;

  const inputs: CampaignDecisionInput[] = [];
  for (const entry of items) {
    const cur = currentBe.get(entry.entity.id);
    const current = week('current', entry, cur, window.current);
    const previous = week('comparison', entry, previousBe.get(entry.entity.id), window.comparison);
    if (!cur || !current || !previous || !entry.currency) continue;
    const metadata = entry.entity.metadata as Record<string, unknown>;
    const edited = typeof metadata.updatedAtProvider === 'string' ? new Date(metadata.updatedAtProvider) : null;
    inputs.push({
      id: entry.entity.id,
      providerEntityId: entry.entity.providerEntityId,
      name: entry.entity.name,
      provider: entry.entity.account.provider as AdsProvider,
      currency: entry.currency,
      storeCurrency: store.currencyCode,
      budget: { amount: typeof metadata.budgetAmount === 'number' ? metadata.budgetAmount : null, mode: typeof metadata.budgetMode === 'string' ? metadata.budgetMode : null },
      lastEditedAt: edited && !Number.isNaN(edited.getTime()) ? edited : null,
      current,
      previous,
      breakEven: cur.breakEven,
      spendShare: totalSpend > 0 && entry.currency === store.currencyCode ? current.spend / totalSpend : null,
      ltv: retention ? ltvCampaign(retention, `${EVIDENCE_PROVIDER[entry.entity.account.provider as AdsProvider]}:${entry.entity.providerEntityId}`, current.spend, MIN_NEW_CUSTOMERS_FOR_COST) : null,
    });
  }
  return { inputs, window: decisionWindow, currentRange: { from: window.current.from, to: window.current.to }, dailySpend: { total: totalSpend / config.windowDays, byProvider } };
}

/**
 * Raises campaign decisions (cut, scale, stop, fill in costs) from break-even and what Metrico's pixel credits (AHM-251).
 * Reads the last two full 7-day weeks ending yesterday. A failed read throws, so the last good findings stay in place.
 * Registered with the findings generator in `workers.ts` because it sits above the intelligence layer.
 */
export function createAdsDecisionFindingSource(
  deps: {
    entities?: Pick<UnifiedPaidEntityService, 'list'>;
    breakEven?: Pick<BreakEvenService, 'forEntities'>;
    stores?: Pick<AdsRepository, 'storeSettings'>;
    trust?: Pick<AdviceTrustService, 'forStore'>;
    guardrails?: Pick<GuardrailsService, 'limits'>;
  } = {},
): FindingDraftSource {
  const trust = deps.trust ?? adviceTrustService;
  const guardrails = deps.guardrails ?? guardrailsService;
  return async (storeId, now) => {
    const loaded = await loadCampaignDecisionInputs(storeId, now, deps);
    if (!loaded) return [];
    const config = ADS_DECISION_CONFIG;
    const { inputs, window: decisionWindow, dailySpend } = loaded;
    const limits = await guardrails.limits(storeId);

    // Can the numbers be trusted? An untrusted platform gets one tracking decision instead of cut and scale decisions (AHM-255).
    const trusts = await trust.forStore(storeId, config.trust);
    const held = new Map<string, number>();
    const spending = new Set<string>();

    const drafts: RecommendationDraft[] = [];
    for (const input of inputs) {
      try {
        const verdict = trusts.get(input.provider);
        if (input.current.spend > 0) spending.add(input.provider);
        const made = adsDecisionDrafts(input, decisionWindow, config).map((draft) => applyGuardrailLimits(draft, input, limits, dailySpend));
        if (verdict?.level === 'UNTRUSTED') {
          const kept = made.filter((draft) => draft.decision?.action !== 'CUT' && draft.decision?.action !== 'SCALE');
          held.set(input.provider, (held.get(input.provider) ?? 0) + (made.length - kept.length));
          drafts.push(...kept);
        } else {
          drafts.push(...made.map((draft) => applyAdviceTrust(draft, verdict, config.trust)));
          const retention = lowRetentionDraft(input, decisionWindow);
          if (retention) drafts.push(retention);
        }
      } catch (error) {
        logger.warn({ err: error, storeId, campaignId: input.id }, 'Ad decision skipped for one campaign');
      }
    }
    for (const [provider, verdict] of trusts) {
      if (verdict.level === 'UNTRUSTED' && spending.has(provider)) drafts.push(trackingUntrustedDraft(verdict, { heldDecisions: held.get(provider) ?? 0, window: decisionWindow }));
    }
    return drafts;
  };
}

export const adsDecisionFindingSource = createAdsDecisionFindingSource();
