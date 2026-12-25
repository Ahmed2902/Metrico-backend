import { prisma } from '../../../lib/prisma.js';
import { lineRuleOf } from '../../feature-flags/index.js';

/** One order line's canonical net revenue and net COGS (AHM-241). Null means Unknown, never zero. */
export interface LineEconomicsFact {
  revenueNet: number | null;
  cogsNet: number | null;
  /** `revenueNet` is null because the line's tax is not read (docs/SALES_WITHOUT_TAX.md). */
  taxNotRead: boolean;
}

const CHUNK = 5_000;
const EPOCH = new Date(0);

/**
 * The current canonical rows for these order lines. A row is current when it was computed after the last cost change that
 * reaches its order (so an override or custom cost edit hides the old row until it is rebuilt), with the line rule the store's
 * switches ask for (so a switch hides every old row at once). A line without a current
 * row is simply absent from the map, which every caller treats as "cost not known yet", never as free.
 */
export async function readLineEconomicsFacts(storeId: string, lineIds: string[]): Promise<Map<string, LineEconomicsFact>> {
  const out = new Map<string, LineEconomicsFact>();
  if (lineIds.length === 0) return out;
  const [state, rule] = await Promise.all([prisma.productEconomicsState.findUnique({ where: { storeId } }), lineRuleOf(storeId)]);
  for (let i = 0; i < lineIds.length; i += CHUNK) {
    const rows = await prisma.orderLineEconomics.findMany({
      where: { storeId, ...rule, orderLineItemId: { in: lineIds.slice(i, i + CHUNK) } },
      select: { orderLineItemId: true, orderedAt: true, computedAt: true, revenueNet: true, cogsNet: true, taxNotRead: true },
    });
    for (const row of rows) {
      const needs = state && row.orderedAt >= state.costsAffectedFrom ? state.costsChangedAt : EPOCH;
      if (row.computedAt < needs) continue;
      out.set(row.orderLineItemId, {
        revenueNet: row.revenueNet === null ? null : Number(row.revenueNet.toString()),
        cogsNet: row.cogsNet === null ? null : Number(row.cogsNet.toString()),
        taxNotRead: row.taxNotRead,
      });
    }
  }
  return out;
}
