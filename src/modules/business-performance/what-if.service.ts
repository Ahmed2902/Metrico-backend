import { z } from 'zod';

import { analyticsRangeQuerySchema } from '../analytics-core/index.js';
import { courierOutcomesService, type CourierOutcomesService } from '../shipments/index.js';
import { buildWhatIf, baselineFromStatement, WHAT_IF_INPUTS, type WhatIfOverrides } from './what-if.js';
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

export class WhatIfService {
  constructor(
    private readonly moneyReader: Pick<MoneyService, 'read'> = moneyService,
    private readonly outcomes: Pick<CourierOutcomesService, 'read'> = courierOutcomesService,
  ) {}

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
      ...buildWhatIf(baselineFromStatement(statement.total, { rate, courierConnected }), overrides),
    };
  }
}

export const whatIfService = new WhatIfService();
