import { moneyService, type RevenueBasis } from '../../business-performance/index.js';

/** How the store counts a sale. Only the rule, no amounts, so it is not limited to the roles that see money. */
export const readSalesBasis = (storeId: string): Promise<RevenueBasis> => moneyService.defaultBasis(storeId);

/** Why the overview gives no profit figure when sales count on delivery. */
export const PROFIT_IS_ON_MONEY =
  'With a courier connected a sale counts when it is delivered. This overview counts orders on the day they are placed, so it gives no profit. Use metrico_get_money_summary for profit; the sales here are the orders placed.';

/**
 * The analytics overview for the connected AI. It works its profit out from orders placed, which is the wrong profit for a store whose
 * sales count on delivery (docs/COURIER_PROFIT.md): it is left out there, so an answer never holds two profits that differ.
 */
export function overviewForAi<T extends { metrics: object; profitability: unknown }>(overview: T, basis: RevenueBasis) {
  if (basis === 'ORDER_PLACED') return overview;
  const metrics = Object.fromEntries(Object.entries(overview.metrics).filter(([key]) => key !== 'contributionAfterAds'));
  return { ...overview, metrics, profitability: { unavailable: PROFIT_IS_ON_MONEY } };
}
