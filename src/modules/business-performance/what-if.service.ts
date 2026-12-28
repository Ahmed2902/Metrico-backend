import { z } from 'zod';

import { analyticsRangeQuerySchema } from '../analytics-core/index.js';
import { taxNotReadIn } from './break-even.js';
import { orderDiscountNetEnabled } from '../feature-flags/index.js';
import { courierOutcomesService, type CourierOutcomesService } from '../shipments/index.js';
import type { Statement } from './money-statement.js';
import { adPlan, AD_TARGET_KINDS, buildWhatIf, baselineFromStatement, WHAT_IF_INPUTS, type AdTargetKind, type WhatIfInput, type WhatIfOverrides } from './what-if.js';
import { moneyService, type MoneyService } from './money.service.js';

const money = z.coerce.number().min(0).max(1_000_000_000);
export const whatIfQuerySchema = analyticsRangeQuerySchema.and(
  z.object({
    price: money.optional(),
    productCost: money.optional(),
    shippingCost: money.optional(),
    paymentFees: money.optional(),
    otherCosts: money.optional(),
    shippingCharged: money.optional(),
    /** Percent, 0..100, as the merchant types it. */
    deliveryRate: z.coerce.number().min(0).max(100).optional(),
  }),
);
export type WhatIfQuery = z.infer<typeof whatIfQuerySchema>;

/** Overrides as typed: delivery rate is a percent on the way in and a fraction inside. */
const toOverrides = (typed: Partial<Record<WhatIfInput, number>>): WhatIfOverrides => {
  const overrides: WhatIfOverrides = {};
  for (const key of WHAT_IF_INPUTS) {
    const value = typed[key];
    if (value !== undefined) overrides[key] = key === 'deliveryRate' ? value / 100 : value;
  }
  return overrides;
};

export const whatIfScenariosSchema = z.object({
  scenarios: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(40),
        /** Type one of ROAS, ad spend, ad cost per order or net profit; the others follow. */
        adTarget: z.object({ kind: z.enum(AD_TARGET_KINDS), value: z.number().min(0).max(1_000_000_000) }).optional(),
        overrides: z.object({
          price: money.optional(),
          productCost: money.optional(),
          shippingCost: money.optional(),
          paymentFees: money.optional(),
          otherCosts: money.optional(),
          shippingCharged: money.optional(),
          deliveryRate: z.number().min(0).max(100).optional(),
        }),
      }),
    )
    .min(1)
    .max(6),
});

export class WhatIfService {
  constructor(
    private readonly moneyReader: Pick<MoneyService, 'read'> = moneyService,
    private readonly outcomes: Pick<CourierOutcomesService, 'read'> = courierOutcomesService,
    private readonly discountNet: (storeId: string) => Promise<boolean> = orderDiscountNetEnabled,
  ) {}

  /** True when the statement's revenue leaves out lines that cannot be read (docs/ORDER_DISCOUNTS.md). Never with the switch off. */
  private async unreadableLines(storeId: string, total: Statement) {
    return total.revenue.netRevenue.state !== 'KNOWN' && (await this.discountNet(storeId));
  }

  /** Several scenarios against one baseline: the store is read once, each scenario only overrides what it types. */
  async readScenarios(storeId: string, query: { from?: string; to?: string; days: number }, scenarios: Array<{ label: string; overrides: Partial<Record<WhatIfInput, number>>; adTarget?: { kind: AdTargetKind; value: number } }>) {
    const { statement, rate, courierConnected } = await this.load(storeId, query);
    const baseline = baselineFromStatement(statement.total, { rate, courierConnected }, { unreadableLines: await this.unreadableLines(storeId, statement.total), taxNotRead: taxNotReadIn(statement) });
    return {
      range: statement.range,
      currency: statement.currency,
      courierConnected,
      today: buildWhatIf(baseline, {}).today,
      currentRoas: baseline.currentRoas,
      scenarios: scenarios.map((s) => {
        const overrides = toOverrides(s.overrides);
        const result = buildWhatIf(baseline, overrides);
        const fixed = statement.total.fixedCosts.state === 'KNOWN' && statement.total.oneOffExpenses.state === 'KNOWN' ? statement.total.fixedCosts.knownAmount + statement.total.oneOffExpenses.knownAmount : null;
        const adTarget = s.adTarget ?? (statement.total.adSpend.state === 'KNOWN' ? { kind: 'adSpend' as const, value: statement.total.adSpend.knownAmount } : null);
        const ads = adTarget ? adPlan({ orders: statement.total.orders, price: result.scenario.price, profitPerOrder: result.scenario.profitPerOrder, fixedAndOneOff: fixed, adCost: baseline.adCost ?? 1, target: adTarget }) : null;
        return { label: s.label, scenario: result.scenario, inputs: result.inputs, adPlan: ads, adPlanBasis: s.adTarget ? 'TYPED' : 'TODAYS_AD_SPEND' };
      }),
      missing: buildWhatIf(baseline, {}).missing,
    };
  }

  private async load(storeId: string, query: { from?: string; to?: string; days: number }) {
    const range = { from: query.from, to: query.to, days: query.days };
    const statement = await this.moneyReader.read(storeId, { ...range, groupBy: 'month', compare: false });
    const courierConnected = statement.courier.connected;
    let rate: number | null = null;
    if (courierConnected) {
      const outcomes = await this.outcomes.read(storeId, range);
      rate = outcomes.deliveryRate.state === 'AVAILABLE' ? outcomes.deliveryRate.value : null;
    }
    return { statement, rate, courierConnected };
  }

  async read(storeId: string, query: WhatIfQuery) {
    const range = { from: query.from, to: query.to, days: query.days };
    const statement = await this.moneyReader.read(storeId, { ...range, groupBy: 'month', compare: false });
    const courierConnected = statement.courier.connected;
    let rate: number | null = null;
    if (courierConnected) {
      const outcomes = await this.outcomes.read(storeId, range);
      rate = outcomes.deliveryRate.state === 'AVAILABLE' ? outcomes.deliveryRate.value : null;
    }
    const overrides: WhatIfOverrides = {};
    for (const key of WHAT_IF_INPUTS) {
      const value = query[key];
      if (value !== undefined) overrides[key] = key === 'deliveryRate' ? value / 100 : value;
    }
    return {
      range: statement.range,
      currency: statement.currency,
      courierConnected,
      ...buildWhatIf(baselineFromStatement(statement.total, { rate, courierConnected }, { unreadableLines: await this.unreadableLines(storeId, statement.total), taxNotRead: taxNotReadIn(statement) }), overrides),
    };
  }
}

export const whatIfService = new WhatIfService();
