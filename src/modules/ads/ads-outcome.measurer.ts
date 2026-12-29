import { campaignsInStoreCurrency, unifiedAdvertisingListQuerySchema, unifiedPaidEntityService, type UnifiedPaidEntityService } from '../advertising/index.js';
import type { OutcomeMeasurer, OutcomeSnapshot } from '../intelligence/index.js';
import { addDateDays } from '../../lib/store-dates.js';
import type { AdsProvider } from './ads-labels.js';
import { lineRuleOf } from '../feature-flags/index.js';
import { AdsRepository } from './ads.repository.js';
import { breakEvenService, type BreakEvenService } from './break-even.service.js';

const MAX_PAGES = 5;
/** Blended figures need at least this share of the spend to have a known return and margin, or they are Unknown. */
const MIN_COVERED_SHARE = 0.5;
/** An edit this long after the decision was marked Done is a second change, not the one being measured. */
const EDIT_GRACE_DAYS = 2;
const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;

/**
 * Reads a campaign and the store's ads as a whole over one window, for the cut and scale outcome check (AHM-254). The same
 * numbers are read before and after, from the same sources the Ads page and the ad decisions use.
 */
export function createAdsOutcomeMeasurer(
  deps: {
    entities?: Pick<UnifiedPaidEntityService, 'list'>;
    breakEven?: Pick<BreakEvenService, 'forEntities'>;
    stores?: Pick<AdsRepository, 'storeSettings'>;
    lineRule?: typeof lineRuleOf;
    inStoreCurrency?: typeof campaignsInStoreCurrency;
  } = {},
): OutcomeMeasurer {
  const entities = deps.entities ?? unifiedPaidEntityService;
  const breakEven = deps.breakEven ?? breakEvenService;
  const stores = deps.stores ?? new AdsRepository();
  const lineRule = deps.lineRule ?? lineRuleOf;
  return {
    actions: ['CUT', 'SCALE'],
    async snapshot({ storeId, target, window, doneOn }): Promise<OutcomeSnapshot> {
      const [store, { withoutTax }] = await Promise.all([stores.storeSettings(storeId), lineRule(storeId)]);
      const empty = (caveat: string): OutcomeSnapshot => ({ window, currency: store?.currencyCode ?? null, values: {}, caveats: [caveat], ...(withoutTax ? { salesWithoutTax: true as const } : {}) });
      if (!store) return empty('The store could not be found.');

      const listed: Awaited<ReturnType<UnifiedPaidEntityService['list']>>['items'] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const result = await entities.list(storeId, 'CAMPAIGN', unifiedAdvertisingListQuerySchema.parse({ from: window.from, to: window.to, page, limit: 100 }));
        listed.push(...result.items);
        if (page * 100 >= result.pagination.total) break;
      }
      const items = await (deps.inStoreCurrency ?? campaignsInStoreCurrency)(listed, store.currencyCode, { current: window }, new Date());
      const inputs = items.map((entry) => ({
        id: entry.entity.id,
        providerEntityId: entry.entity.providerEntityId,
        provider: entry.entity.account.provider as AdsProvider,
        currency: entry.currency,
        spend: entry.current.spend,
        accountSpend: entry.accountSpend?.current,
        providerRoas: entry.current.providerRoas,
      }));
      const results = await breakEven.forEntities(storeId, 'CAMPAIGN', inputs, window);

      // One campaign's profit after ads: what its credited revenue leaves after product cost, minus what it cost to run.
      const profitOf = (spend: number | null, roas: number | null | undefined, margin: number | null | undefined) =>
        spend !== null && roas !== null && roas !== undefined && margin !== null && margin !== undefined ? round(spend * (roas * margin - 1), 2) : null;

      let totalSpend = 0;
      let knownSpend = 0;
      let knownRevenue = 0;
      let knownProfit = 0;
      for (const entry of items) {
        if (entry.currency !== store.currencyCode) continue;
        const spend = entry.current.spend ?? 0;
        if (spend <= 0) continue;
        totalSpend += spend;
        const be = results.get(entry.entity.id);
        const profit = profitOf(spend, be?.attributed.roas, be?.breakEven.marginRatio);
        if (profit === null || !be || be.attributed.roas === null) continue;
        knownSpend += spend;
        knownRevenue += spend * be.attributed.roas;
        knownProfit += profit;
      }
      const covered = totalSpend > 0 && knownSpend / totalSpend >= MIN_COVERED_SHARE;

      const entry = items.find((item) => item.entity.id === target.id);
      const be = entry ? results.get(entry.entity.id) : undefined;
      const caveats: string[] = [];
      if (!entry) caveats.push(`${target.name ?? 'The campaign'} has no ad data in this period.`);
      const metadata = (entry?.entity.metadata ?? {}) as Record<string, unknown>;
      const edited = typeof metadata.updatedAtProvider === 'string' ? metadata.updatedAtProvider.slice(0, 10) : null;
      if (window.from > doneOn && edited !== null && edited > addDateDays(doneOn, EDIT_GRACE_DAYS) && edited <= window.to) {
        caveats.push(`${target.name ?? 'the campaign'} was edited again on ${edited}, after the change was made, so the two edits cannot be told apart.`);
      }
      return {
        window,
        currency: entry?.currency ?? store.currencyCode,
        values: {
          spend: entry ? (entry.current.spend ?? null) : null,
          creditedOrders: be?.attributed.orders ?? null,
          creditedRoas: be?.attributed.roas ?? null,
          breakEvenRoas: be?.breakEven.roas ?? null,
          contribution: entry && be ? profitOf(entry.current.spend, be.attributed.roas, be.breakEven.marginRatio) : null,
          blendedSpend: totalSpend > 0 ? round(totalSpend, 2) : null,
          blendedRoas: covered ? round(knownRevenue / knownSpend) : null,
          blendedContribution: covered ? round(knownProfit, 2) : null,
          blendedCoveredShare: totalSpend > 0 ? round(knownSpend / totalSpend, 3) : null,
        },
        caveats,
        ...(withoutTax ? { salesWithoutTax: true as const } : {}),
      };
    },
  };
}

export const adsOutcomeMeasurer = createAdsOutcomeMeasurer();
