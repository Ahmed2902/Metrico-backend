import { unifiedAdvertisingListQuerySchema, unifiedPaidEntityService, type UnifiedPaidEntityService } from '../advertising/index.js';
import type { FindingDraftSource, RecommendationDraft } from '../intelligence/index.js';
import { logger } from '../../lib/logger.js';
import { adviceTrustService, applyAdviceTrust, trackingUntrustedDraft, type AdviceTrustService } from './advice-trust.js';
import { adsDecisionDrafts, type AdsWeek, type CampaignDecisionInput, type DecisionWindow } from './ads-decisions.js';
import { ADS_DECISION_CONFIG } from './ads-decision.config.js';
import type { AdsProvider } from './ads-labels.js';
import { AdsRepository } from './ads.repository.js';
import { breakEvenService, type BreakEvenService, type EntityBreakEven } from './break-even.service.js';

const MAX_PAGES = 5;
const DAY_MS = 86_400_000;
const dayStart = (date: string) => new Date(`${date}T00:00:00.000Z`);
const dayEnd = (date: string) => new Date(`${date}T23:59:59.999Z`);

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
  } = {},
): FindingDraftSource {
  const entities = deps.entities ?? unifiedPaidEntityService;
  const breakEven = deps.breakEven ?? breakEvenService;
  const stores = deps.stores ?? new AdsRepository();
  const trust = deps.trust ?? adviceTrustService;
  return async (storeId, now) => {
    const store = await stores.storeSettings(storeId);
    if (!store) return [];
    const asOf = new Date(now.getTime() - DAY_MS); // the window ends yesterday so both weeks are complete days
    const config = ADS_DECISION_CONFIG;

    const items: Awaited<ReturnType<UnifiedPaidEntityService['list']>>['items'] = [];
    let window: Awaited<ReturnType<UnifiedPaidEntityService['list']>>['window'] | null = null;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const result = await entities.list(
        storeId,
        'CAMPAIGN',
        unifiedAdvertisingListQuerySchema.parse({ days: config.windowDays, page, limit: 100 }),
        asOf,
      );
      window = result.window;
      items.push(...result.items);
      if (page * 100 >= result.pagination.total) break;
    }
    if (!window || items.length === 0) return [];

    const inputsOf = (period: 'current' | 'comparison') =>
      items.map((entry) => ({
        id: entry.entity.id,
        providerEntityId: entry.entity.providerEntityId,
        provider: entry.entity.account.provider as AdsProvider,
        currency: entry.currency,
        spend: entry[period].spend,
        providerRoas: entry[period].providerRoas,
      }));
    const [currentBe, previousBe] = await Promise.all([
      breakEven.forEntities(storeId, 'CAMPAIGN', inputsOf('current'), window.current),
      breakEven.forEntities(storeId, 'CAMPAIGN', inputsOf('comparison'), window.comparison),
    ]);

    const totalSpend = items.reduce((sum, entry) => sum + (entry.currency === store.currencyCode ? (entry.current.spend ?? 0) : 0), 0);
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
        providerRoas: entry[period].providerRoas,
        providerConversions: entry[period].providerConversions,
        attributed: be.attributed,
      };
    };

    // Can the numbers be trusted? An untrusted platform gets one tracking decision instead of cut and scale decisions (AHM-255).
    const trusts = await trust.forStore(storeId, config.trust);
    const held = new Map<string, number>();
    const spending = new Set<string>();

    const drafts: RecommendationDraft[] = [];
    for (const entry of items) {
      const cur = currentBe.get(entry.entity.id);
      const current = week('current', entry, cur, window.current);
      const previous = week('comparison', entry, previousBe.get(entry.entity.id), window.comparison);
      if (!cur || !current || !previous || !entry.currency) continue;
      const metadata = entry.entity.metadata as Record<string, unknown>;
      const edited = typeof metadata.updatedAtProvider === 'string' ? new Date(metadata.updatedAtProvider) : null;
      const input: CampaignDecisionInput = {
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
      };
      try {
        const verdict = trusts.get(input.provider);
        if (input.current.spend > 0) spending.add(input.provider);
        const made = adsDecisionDrafts(input, decisionWindow, config);
        if (verdict?.level === 'UNTRUSTED') {
          const kept = made.filter((draft) => draft.decision?.action !== 'CUT' && draft.decision?.action !== 'SCALE');
          held.set(input.provider, (held.get(input.provider) ?? 0) + (made.length - kept.length));
          drafts.push(...kept);
        } else {
          drafts.push(...made.map((draft) => applyAdviceTrust(draft, verdict, config.trust)));
        }
      } catch (error) {
        logger.warn({ err: error, storeId, campaignId: entry.entity.id }, 'Ad decision skipped for one campaign');
      }
    }
    for (const [provider, verdict] of trusts) {
      if (verdict.level === 'UNTRUSTED' && spending.has(provider)) drafts.push(trackingUntrustedDraft(verdict, { heldDecisions: held.get(provider) ?? 0, window: decisionWindow }));
    }
    return drafts;
  };
}

export const adsDecisionFindingSource = createAdsDecisionFindingSource();
