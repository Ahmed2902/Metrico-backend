import { z } from 'zod';

import { analyticsRangeQuerySchema, compareWithSchema } from '../analytics-core/index.js';
import { EGYPT_GOVERNORATES } from '../regions/index.js';
import { courierOutcomesService, type CourierOutcomesService } from '../shipments/index.js';
import { BusinessPerformanceRepository } from './business-performance.repository.js';
import { buildCostPerDeliveredOrder, costChange, type CostOrder } from './cost-per-delivered-order.js';
import { COMPARISON_NOT_COVERED, moneyService, type MoneyService } from './money.service.js';
import { measure, type Measure } from './money-statement.js';

export const costPerOrderQuerySchema = analyticsRangeQuerySchema.and(compareWithSchema).and(
  z.object({
    compare: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
  }),
);
export type CostPerOrderQuery = z.infer<typeof costPerOrderQuerySchema>;

const REGION_NAMES = new Map<string, string>(EGYPT_GOVERNORATES.flatMap((g) => [[g.code, g.name], [`EG-${g.code}`, g.name]] as Array<[string, string]>));
const FULFILMENT_CATEGORIES = ['SHIPPING', 'OPERATIONS'] as const;

/** Packaging and other fulfilment costs of one order: custom costs filed as Shipping or Operations. A cost that could not be priced makes it Unknown (the category of an unpriced cost is not known). */
function packagingOf(otherCosts: Record<string, number>, unknownItems: number): Measure {
  const amount = FULFILMENT_CATEGORIES.reduce((sum, c) => sum + (otherCosts[c] ?? 0), 0);
  return unknownItems > 0 ? { amount, known: 0, total: 1 } : { amount, known: 1, total: 1 };
}

export class CostPerDeliveredOrderService {
  constructor(
    private readonly money: MoneyService = moneyService,
    private readonly outcomes: Pick<CourierOutcomesService, 'orderOutcomes'> = courierOutcomesService,
    private readonly repository = new BusinessPerformanceRepository(),
  ) {}

  /** Cost orders of one store-local range, with what happened to each. */
  private async orders(storeId: string, from: string, to: string, currency: string) {
    const [level, outcomes] = await Promise.all([this.money.orderLevel(storeId, from, to, currency), this.outcomes.orderOutcomes(storeId, { from, to, days: 1 })]);
    const dimensions = await this.repository.orderDimensions(storeId, level.rows.map((r) => r.orderId));
    const courierConnected = outcomes.connectedSince !== null;
    let assumed = 0;
    let confirmed = 0;

    const orders: CostOrder[] = level.rows.map((row) => {
      const dim = dimensions.get(row.orderId);
      const shipment = outcomes.byOrder.get(row.orderId);
      let delivered = false;
      if (shipment !== undefined) {
        // The courier has a shipment for this order: only its confirmation counts.
        delivered = shipment.verified === 'DELIVERED';
        if (delivered) confirmed += 1;
      } else if (!courierConnected) {
        // No courier at all: Shopify fulfilment stands in as Assumed delivery.
        delivered = dim?.fulfilled === true;
        if (delivered) assumed += 1;
      }
      const m = row.money;
      return {
        orderId: row.orderId,
        regionKey: dim?.regionKey ?? null,
        regionName: dim?.regionKey ? (REGION_NAMES.get(dim.regionKey) ?? dim.regionKey) : null,
        products: dim?.products ?? [],
        delivered,
        shipping: m.shippingCost,
        codFee: m.codFee ?? measure(),
        packaging: packagingOf(m.otherCosts, m.otherCostsUnknown),
        returnLoss: { amount: row.returnLossRecognised, unknown: row.returnLossUnknown },
      };
    });
    return { orders, level, outcomes, delivered: { assumed, confirmed } };
  }

  async read(storeId: string, query: CostPerOrderQuery) {
    const { store, from, to } = await this.money.resolveRange(storeId, query);
    const current = await this.orders(storeId, from, to, store.currencyCode);
    const built = buildCostPerDeliveredOrder(current.orders);

    let comparison: { range: { from: string; to: string }; total: typeof built.total; change: ReturnType<typeof costChange> } | null = null;
    const compared = query.compare ? await this.money.comparisonPeriod(storeId, from, to, store.ianaTimezone, query.compareWith) : null;
    if (compared) {
      const { from: prevFrom, to: prevTo } = compared;
      const previous = await this.orders(storeId, prevFrom, prevTo, store.currencyCode);
      const prevTotal = buildCostPerDeliveredOrder(previous.orders).total;
      comparison = { range: { from: prevFrom, to: prevTo }, total: prevTotal, change: costChange(built.total, prevTotal) };
    }

    const courierConnected = current.outcomes.connectedSince !== null;
    const deliveredBasis = !courierConnected ? 'ASSUMED' : current.delivered.assumed > 0 ? 'MIXED' : 'COURIER_CONFIRMED';
    const dataQuality: Array<{ code: string; severity: 'INFO' | 'WARNING'; message: string; count?: number }> = [];
    if (query.compare && !compared) dataQuality.push(COMPARISON_NOT_COVERED);
    if (current.level.truncated || current.outcomes.truncated) dataQuality.push({ code: 'ORDERS_TRUNCATED', severity: 'WARNING', message: 'The period has more orders than one read covers. Pick a shorter period.' });
    if (current.level.counts.otherCurrency > 0) dataQuality.push({ code: 'ORDERS_OTHER_CURRENCY', severity: 'WARNING', message: 'Orders in another currency are left out.', count: current.level.counts.otherCurrency });
    if (built.total.state === 'PARTIAL') dataQuality.push({ code: 'COST_COMPONENT_UNKNOWN', severity: 'WARNING', message: 'Some costs are Unknown, so the total is Partial, never zero. The known parts are shown.', count: built.total.missing.length });

    return {
      range: { from, to, timezone: store.ianaTimezone },
      currency: store.currencyCode,
      courier: { connected: courierConnected },
      basis: {
        formula: 'cost per delivered order = (shipping + COD fees + packaging and other fulfilment + return loss) / delivered orders',
        orders: 'Orders created in the range, not cancelled, in the store currency: the same orders as the Money statement. Parcels that came back are in the cost, not in the delivered count.',
        delivered: deliveredBasis === 'ASSUMED' ? 'Assumed: Shopify says fulfilled. Connect a courier to confirm delivery.' : deliveredBasis === 'MIXED' ? 'Courier-confirmed where the courier has the order, Assumed from Shopify fulfilment for older orders.' : 'Courier-confirmed.',
        deliveredBasis,
        packaging: 'Custom costs filed under Shipping or Operations (any charge basis). An unpriced cost makes it Unknown.',
        returnLoss: 'Confirmed return loss on the order, dated with the order. Money dates it by the day it was confirmed.',
        unknown: courierConnected ? 'Unknown parts make a component Partial; its known amount is shown.' : 'Return loss and COD fees that are not known are Unknown, never zero.',
      },
      ...built,
      comparison,
      dataQuality,
    };
  }
}

export const costPerDeliveredOrderService = new CostPerDeliveredOrderService();
