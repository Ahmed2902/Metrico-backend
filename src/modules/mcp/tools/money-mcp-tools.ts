import { z } from 'zod';

import { costPerDeliveredOrderService, moneyService, type CostPerDeliveredOrderService, type MoneyService } from '../../business-performance/index.js';
import { costService, courierFeeCheckService, type CostService, type CourierFeeCheckService } from '../../costs/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/**
 * Money in & out, read-only (AHM-185). The numbers are the Money statement's own lines, so a connected AI can never
 * quote a profit that differs from the Money screen. An unknown amount is `null` with a state; it is never 0.
 */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };
const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const rangeProps = {
  days: { type: 'integer', minimum: 1, maximum: 90, description: 'Completed store-local days ending today. Defaults to 30. Ignored when from and to are given.' },
  from: { ...DATE, description: 'Start date (YYYY-MM-DD, store timezone). Give together with to.' },
  to: { ...DATE, description: 'End date (YYYY-MM-DD, store timezone). Give together with from.' },
};

export const MONEY_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_money_summary',
    title: 'Money in and out for a period',
    description:
      'Gross sales to net profit for a period, from the same statement as the Money screen: gross sales, discounts, refunds, net revenue, shipping charged, product cost, shipping cost, payment fees, return loss, other costs, ad spend, fixed costs, one-off expenses, contribution and net profit. Every line has amount, state (KNOWN, PARTIAL or UNKNOWN), coverage and sources. A missing input makes a line PARTIAL or UNKNOWN with amount null (knownAmount adds only what is known); it is never zero. Includes the previous period and the change per line. Read-only.',
    inputSchema: { type: 'object', properties: { ...rangeProps, compare: { type: 'boolean', description: 'Include the previous period of the same length. Defaults to true.' }, basis: { type: 'string', enum: ['ORDER_PLACED', 'DELIVERED', 'CASH_PAID_OUT'], description: 'When revenue counts: ORDER_PLACED (default) counts an order on the day it was placed; DELIVERED counts it on the day it was delivered (courier-confirmed with a courier, Assumed from Shopify fulfilment without one), and orders not delivered yet are listed as pending delivery. CASH_PAID_OUT is Assumed: it counts the cash a few days after delivery, because Metrico does not read courier payouts yet; the revenueBasis.assumption says how many.' } }, additionalProperties: false },
    outputSchema,
    annotations,
  },
  {
    name: 'metrico_get_cost_breakdown',
    title: 'Where the money went',
    description:
      'Every cost line for a period with its amount, state, sources, and share of net revenue (null when either is not fully known): product cost (unit and custom), shipping cost, payment fees (actual and estimated), return loss, other costs by category, ad spend by channel, fixed costs and one-off expenses. Read-only.',
    inputSchema: { type: 'object', properties: rangeProps, additionalProperties: false },
    outputSchema,
    annotations,
  },
  {
    name: 'metrico_get_cost_coverage',
    title: 'How complete the cost data is',
    description:
      'How much of the cost data is known for a period: the share of sold lines with a product cost, the share of payment fees and shipping costs that could be worked out, and the units and orders with a known product cost. Low coverage means profit is partial or unknown. Read-only.',
    inputSchema: { type: 'object', properties: rangeProps, additionalProperties: false },
    outputSchema,
    annotations,
  },
  {
    name: 'metrico_get_cost_per_delivered_order',
    title: 'What each delivered order really costs',
    description:
      'Cost per delivered order for a period: shipping, courier COD fees, packaging and other fulfilment costs, and return loss, divided by the orders that were delivered, so parcels that came back make the delivered ones dearer. Gives each component, the total, the change against the previous period, and splits by region and by product. Delivered is courier-confirmed with a courier connected and Assumed from Shopify fulfilment without one; the basis says which. A cost that is not known makes that component Partial and the total null; it is never zero. With no delivered orders there is no figure. Read-only.',
    inputSchema: { type: 'object', properties: { ...rangeProps, compare: { type: 'boolean', description: 'Include the previous period of the same length. Defaults to true.' } }, additionalProperties: false },
    outputSchema,
    annotations,
  },
  {
    name: 'metrico_get_courier_overcharges',
    title: 'Courier charges above the expected fees',
    description:
      'Courier charges above the fees the merchant said to expect, for a period: a delivery fee above the regional rate (often a higher zone tier), a cash-on-delivery fee above the flat or percentage rate, a return fee above the return rate, and a return billed more than once for the same order. Each flag names the parcel, the order, the region, what was expected, what was charged and the difference, and the totals are per currency. A charge within the rounding tolerance is not flagged. With no courier connected or no expected-fee card entered there are no flags and the state says why. A fee the courier did not report is not compared. The check is built against mocked Bosta fees until they are verified on a live account. Read-only.',
    inputSchema: { type: 'object', properties: rangeProps, additionalProperties: false },
    outputSchema,
    annotations,
  },
] as const;

const range = z
  .object({
    days: z.number().int().min(1).max(90).optional(),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  })
  .strict()
  .refine((v) => Boolean(v.from) === Boolean(v.to), { message: 'from and to must be given together' });
const summaryInput = range.and(z.object({ compare: z.boolean().default(true), basis: z.enum(['ORDER_PLACED', 'DELIVERED', 'CASH_PAID_OUT']).default('ORDER_PLACED') }).partial({ compare: true, basis: true }));
const names = new Set(MONEY_MCP_TOOLS.map((t) => t.name));

type Line = { amount: number | null; knownAmount: number; state: string; coverage: { known: number; total: number } | null; sources: string[]; notes: string[] };
const compactLine = (line: Line, base: number | null) => ({
  amount: line.amount,
  knownAmount: line.knownAmount,
  state: line.state,
  coverage: line.coverage,
  sources: line.sources,
  notes: line.notes,
  shareOfNetRevenue: line.amount !== null && base !== null && base > 0 ? Math.round((line.amount / base) * 10_000) / 10_000 : null,
});
const ratio = (c: { known: number; total: number } | null) => (c && c.total > 0 ? Math.round((c.known / c.total) * 10_000) / 10_000 : null);

export class MoneyMcpToolExecutor {
  constructor(
    private readonly money: Pick<MoneyService, 'read'> = moneyService,
    private readonly costs: Pick<CostService, 'coverage'> = costService,
    private readonly costPerOrder: Pick<CostPerDeliveredOrderService, 'read'> = costPerDeliveredOrderService,
    private readonly feeCheck: Pick<CourierFeeCheckService, 'read'> = courierFeeCheckService,
  ) {}

  has(name: string) {
    return names.has(name);
  }

  private query(a: z.infer<typeof range>, compare: boolean, basis?: 'ORDER_PLACED' | 'DELIVERED' | 'CASH_PAID_OUT') {
    return { ...(a.from ? { from: a.from, to: a.to } : {}), days: a.days ?? 30, groupBy: 'month' as const, compare, ...(basis ? { basis } : {}) };
  }

  async call(storeId: string, name: string, raw: unknown) {
    const args = raw ?? {};
    switch (name) {
      case 'metrico_get_money_summary': {
        const parsed = summaryInput.parse(args) as z.infer<typeof range> & { compare?: boolean; basis?: 'ORDER_PLACED' | 'DELIVERED' | 'CASH_PAID_OUT' };
        const statement = await this.money.read(storeId, this.query(parsed, parsed.compare ?? true, parsed.basis));
        return {
          currency: statement.currency,
          revenueBasis: statement.revenueBasis,
          range: statement.range,
          orders: statement.orders,
          courier: statement.courier,
          basis: statement.basis,
          total: statement.total,
          comparison: statement.comparison,
          dataQuality: statement.dataQuality,
        };
      }
      case 'metrico_get_cost_breakdown': {
        const parsed = range.parse(args);
        const { total, currency, range: r, dataQuality } = await this.money.read(storeId, this.query(parsed, false));
        const base = total.revenue.netRevenue.amount;
        const c = total.costs;
        return {
          currency,
          range: r,
          netRevenue: total.revenue.netRevenue.amount,
          costs: {
            cogs: { ...compactLine(c.cogs, base), unit: compactLine(c.cogs.components.unit, base), custom: compactLine(c.cogs.components.custom, base) },
            shippingCost: compactLine(c.shippingCost, base),
            paymentFees: { ...compactLine(c.paymentFees, base), actual: compactLine(c.paymentFees.components.actual, base), estimated: compactLine(c.paymentFees.components.estimated, base) },
            returnLoss: { ...compactLine(c.returnLoss, base), pendingAmount: c.returnLoss.pendingAmount },
            otherCosts: { ...compactLine(c.otherCosts, base), byCategory: c.otherCosts.byCategory },
            adSpend: { ...compactLine(total.adSpend, base), byChannel: Object.fromEntries(Object.entries(total.adSpend.byChannel).map(([k, v]) => [k, compactLine(v, base)])) },
            fixedCosts: compactLine(total.fixedCosts, base),
            oneOffExpenses: compactLine(total.oneOffExpenses, base),
          },
          dataQuality,
        };
      }
      case 'metrico_get_cost_coverage': {
        const parsed = range.parse(args);
        const [statement, units] = await Promise.all([this.money.read(storeId, this.query(parsed, false)), this.costs.coverage(storeId, { ...(parsed.from ? { from: parsed.from, to: parsed.to } : {}), days: parsed.days ?? 30 })]);
        const c = statement.total.costs;
        const lines = { cogs: c.cogs, shippingCost: c.shippingCost, paymentFees: c.paymentFees, otherCosts: c.otherCosts };
        return {
          range: statement.range,
          currency: statement.currency,
          lines: Object.fromEntries(Object.entries(lines).map(([k, v]) => [k, { state: v.state, known: v.coverage?.known ?? null, total: v.coverage?.total ?? null, share: ratio(v.coverage) }])),
          returnLoss: { state: c.returnLoss.state, notes: c.returnLoss.notes },
          productCost: units,
          netProfitState: statement.total.netProfit.state,
          hint: 'Where a share is below 1, profit for the period is PARTIAL or UNKNOWN. Add the missing costs in Metrico to complete it.',
        };
      }
      case 'metrico_get_cost_per_delivered_order': {
        const parsed = summaryInput.parse(args) as z.infer<typeof range> & { compare?: boolean };
        const q = this.query(parsed, parsed.compare ?? true);
        return this.costPerOrder.read(storeId, { days: q.days, ...(q.from ? { from: q.from, to: q.to } : {}), compare: q.compare });
      }
      case 'metrico_get_courier_overcharges': {
        const parsed = range.parse(args);
        return this.feeCheck.read(storeId, { days: parsed.days ?? 30, ...(parsed.from ? { from: parsed.from, to: parsed.to! } : {}) });
      }
      default:
        throw new Error(`Unknown Metrico MCP tool: ${name}`);
    }
  }
}
export const moneyMcpToolExecutor = new MoneyMcpToolExecutor();
