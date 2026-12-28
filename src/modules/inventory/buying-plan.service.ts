import { DEFAULT_COVER_DAYS } from '../../lib/suggested-units.js';
import { costService, type CostService } from '../costs/index.js';
import { fxService } from '../fx/index.js';
import { buildBuyingPlan, dueSoon, planItem, type BuyingPlan } from './buying-plan.model.js';
import { forecastService, type ForecastService } from './forecast.service.js';
import { stockPurchaseService, type StockPurchaseService } from './purchase.service.js';

/** An amount in another currency on one day, or null when there is no rate for it. */
export type PurchaseConverter = (amount: number, from: string, to: string, date: string) => Promise<number | null>;

/** Purchases use the existing daily rates. There are none for days still ahead: pass today's date for a later payment. */
export const convertPurchaseAmount: PurchaseConverter = async (amount, from, to, date) => {
  if (from === to) return amount;
  const result = await fxService.convert(String(amount), from, to, date);
  return result.status === 'AVAILABLE' ? Number(result.amount) : null;
};

/** The stock buying plan, from the same forecast, planning and costs the inventory screens show. Read-only. */
export class BuyingPlanService {
  constructor(
    private readonly forecast: Pick<ForecastService, 'compute'> = forecastService,
    private readonly purchases: Pick<StockPurchaseService, 'outstanding' | 'supplierTerms'> = stockPurchaseService,
    private readonly costs: Pick<CostService, 'unitCostsAt'> = costService,
    private readonly convert: PurchaseConverter = convertPurchaseAmount,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** `listDays`: also orders due up to that many days ahead, for the cash forecast. */
  async read(storeId: string, query: { coverDays?: number; listDays?: number } = {}): Promise<BuyingPlan> {
    const coverDays = query.coverDays ?? DEFAULT_COVER_DAYS;
    const [{ facts, items, truncated }, outstanding, terms] = await Promise.all([
      this.forecast.compute(storeId, { includeNoDemand: true }),
      this.purchases.outstanding(storeId),
      this.purchases.supplierTerms(storeId),
    ]);
    const { today, store } = facts.context;
    const currency = store.currencyCode;
    // Only what the plan lists needs a cost.
    const listed = items.filter((i) => planItem(i, null, coverDays, today, query.listDays) !== null);
    const costs = listed.length === 0 ? new Map<string, never>() : await this.costs.unitCostsAt(storeId, listed.map((i) => ({ variantId: i.variantId, productId: i.product.id })), this.now());
    // The supplier is paid the purchase price, with its VAT, so the merchant's own extra costs per unit (packaging, labels) are left out.
    const unitCosts = new Map([...costs].map(([variantId, cost]) => [variantId, cost.paidCost ?? cost.baseCost]));
    const due = await dueSoon(outstanding, today, currency, this.convert);
    return buildBuyingPlan({ currency, today, coverDays, listDays: query.listDays, variants: items, unitCosts, terms, purchases: outstanding, due, truncated: truncated ? { shown: items.length, total: facts.total } : null });
  }
}

export const buyingPlanService = new BuyingPlanService();
