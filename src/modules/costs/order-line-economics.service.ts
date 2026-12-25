import { logger } from '../../lib/logger.js';
import { orderLineEconomicsRepository, type OrderLineEconomicsRepository, type OrderLineEconomicsRow } from './order-line-economics.repository.js';
import { returnsService, type ReturnsService } from './returns.service.js';

/** Orders older than this are not backfilled by the sweep (a report on them rebuilds them on demand, within its budget). */
const HORIZON_DAYS = 400;
const BATCH = 100;
const DAY_MS = 86_400_000;
const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

type Economics = Awaited<ReturnType<ReturnsService['economicsForOrders']>>[number];

/**
 * Builds the per-line facts (AHM-241). One line's row is its net revenue and net COGS from the same resolver and the same
 * line engine the Money statement uses, so a product's profit is the sum of rows and equals the statement's product lines.
 *
 * Per-order custom costs (a box per order) cannot be placed on one product; they stay at order level, as in the statement.
 * Custom COGS items that apply per unit or per percent of a line are added to that line, and one Unknown among them makes
 * the line's cost Unknown.
 */
export function factRowsForOrder(storeId: string, e: Economics, computedAt: Date): OrderLineEconomicsRow[] {
  const resolvedByLine = new Map(e.resolvedCosts.lines.map((l) => [l.lineId, l]));
  return e.view.economics.lines.map((line) => {
    const items = (resolvedByLine.get(line.lineId)?.items ?? []).filter((item) => item.category === 'COGS');
    const customUnknown = items.some((item) => item.amount === null);
    const custom = items.reduce((sum, item) => sum + (item.amount ?? 0), 0);
    const cogsNet = line.cogs.status === 'KNOWN' && line.cogs.net !== null && !customUnknown ? round(line.cogs.net + custom) : null;
    return {
      storeId,
      orderId: e.order.id,
      orderLineItemId: line.lineId,
      productId: line.productId,
      variantId: line.variantId,
      orderedAt: e.order.shopifyCreatedAt,
      currency: e.view.currency,
      unitsSold: line.units.sold,
      unitsRefunded: line.units.refunded,
      unitsReversed: line.cogs.reversedUnits,
      revenueNet: line.revenue.status === 'KNOWN' ? line.revenue.net : null,
      cogsNet,
      computedAt,
      discountNet: e.order.discountNet,
      withoutTax: e.order.withoutTax,
      taxNotRead: line.revenue.reason === 'TAX_NOT_READ',
    };
  });
}

export class OrderLineEconomicsService {
  constructor(
    private readonly repository: OrderLineEconomicsRepository = orderLineEconomicsRepository,
    private readonly returns: ReturnsService = returnsService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Recomputes the rows of these orders. `computedAt` is taken before the read, so a change landing mid-build is caught next time. */
  async rebuildOrders(storeId: string, orderIds: string[]): Promise<number> {
    if (orderIds.length === 0) return 0;
    const computedAt = this.now();
    const economics = await this.returns.economicsForOrders(storeId, orderIds);
    const rows = economics.flatMap((e) => factRowsForOrder(storeId, e, computedAt));
    await this.repository.replace(storeId, orderIds, rows);
    return economics.length;
  }

  /**
   * Makes the rows of a report window current, up to `budget` orders. Returns how many orders still wait, so a caller can
   * say the figure is still being prepared instead of presenting a partial sum as a total.
   */
  async ensureWindow(storeId: string, from: Date, to: Date, budget = 300): Promise<{ rebuilt: number; pending: number }> {
    const stale = await this.repository.ordersNeedingRebuild({ storeId, from, to, limit: budget + 1 });
    const take = stale.slice(0, budget);
    let rebuilt = 0;
    for (let i = 0; i < take.length; i += BATCH) rebuilt += await this.rebuildOrders(storeId, take.slice(i, i + BATCH).map((o) => o.id));
    return { rebuilt, pending: Math.max(0, stale.length - take.length) };
  }

  /** The background pass: rebuilds up to `limit` stale or missing orders across stores, newest first. */
  async sweep(limit = 200): Promise<number> {
    const from = new Date(this.now().getTime() - HORIZON_DAYS * DAY_MS);
    const stale = await this.repository.ordersNeedingRebuild({ from, limit });
    const byStore = new Map<string, string[]>();
    for (const order of stale) byStore.set(order.storeId, [...(byStore.get(order.storeId) ?? []), order.id]);
    let rebuilt = 0;
    for (const [storeId, ids] of byStore) {
      try {
        for (let i = 0; i < ids.length; i += BATCH) rebuilt += await this.rebuildOrders(storeId, ids.slice(i, i + BATCH));
      } catch (error) {
        logger.error({ err: error, storeId }, 'Product economics rebuild failed for a store');
      }
    }
    return rebuilt;
  }

}

export const orderLineEconomicsService = new OrderLineEconomicsService();
