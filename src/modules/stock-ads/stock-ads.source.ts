import { ADS_DECISION_CONFIG, adviceTrustService, breakEvenService, headroomDraft, loadCampaignDecisionInputs, type AdviceTrustService, type BreakEvenService, type CampaignDecisionInputs } from '../ads/index.js';
import { productStockService, type ProductStockService } from '../inventory/index.js';
import type { FindingDraftSource } from '../intelligence/index.js';
import { stockAdsDrafts, type StockAdsCampaign } from './stock-ads.js';

interface Deps {
  load?: (storeId: string, now: Date) => Promise<CampaignDecisionInputs | null>;
  stock?: Pick<ProductStockService, 'read'>;
  breakEven?: Pick<BreakEvenService, 'campaignProductSpend'>;
  trust?: Pick<AdviceTrustService, 'forStore'>;
}

/**
 * Raises the stock × ads findings (AHM-258) from the same campaign results the ad decisions use and the same stock the Inventory
 * findings use. A failed read throws, so the last good findings stay in place. Registered in `finding-sources.ts`.
 */
export function createStockAdsFindingSource(deps: Deps = {}): FindingDraftSource {
  const load = deps.load ?? ((storeId: string, now: Date) => loadCampaignDecisionInputs(storeId, now));
  const stock = deps.stock ?? productStockService;
  const breakEven = deps.breakEven ?? breakEvenService;
  const trust = deps.trust ?? adviceTrustService;
  return async (storeId, now) => {
    const loaded = await load(storeId, now);
    if (!loaded || loaded.inputs.length === 0) return [];
    const [read, spendByCampaign, trusts] = await Promise.all([
      stock.read(storeId, now),
      breakEven.campaignProductSpend(storeId, loaded.inputs.map((i) => i.id), loaded.currentRange),
      trust.forStore(storeId, ADS_DECISION_CONFIG.trust),
    ]);
    const advertised = new Set<string>();
    for (const entry of spendByCampaign.values()) for (const product of entry.products) if (product.spend > 0) advertised.add(product.productId);
    const campaigns: StockAdsCampaign[] = loaded.inputs.map((campaign) => {
      // A campaign on a platform whose tracking is not trusted is not a raise candidate, the same as in the ad decisions.
      const untrusted = trusts.get(campaign.provider)?.level === 'UNTRUSTED';
      const raise = untrusted ? null : headroomDraft(campaign, loaded.window)?.evidence.raiseShare;
      return { campaign, raiseShare: typeof raise === 'number' ? raise : null, spend: spendByCampaign.get(campaign.id) ?? null };
    });
    return stockAdsDrafts({ window: loaded.window, storeCurrency: read.currency, campaigns, products: read.products, slow: read.slow, advertisedProductIds: advertised, slowMovingDays: read.slowMovingDays });
  };
}

export const stockAdsFindingSource = createStockAdsFindingSource();
