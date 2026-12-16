import { z } from 'zod';

import { analyticsRangeQuerySchema } from '../analytics-core/index.js';
import { explainMetric, EXPLAIN_METRICS } from './metric-explain.js';
import { moneyService, type MoneyService } from './money.service.js';

export const explainQuerySchema = analyticsRangeQuerySchema.and(z.object({ metric: z.enum(EXPLAIN_METRICS) }));
export type ExplainQuery = z.infer<typeof explainQuerySchema>;

/** "How it adds up" for a headline number, from the same Money read the screens use (AHM-289). */
export class MetricExplainService {
  constructor(private readonly money: Pick<MoneyService, 'read'> = moneyService) {}

  async read(storeId: string, query: ExplainQuery) {
    const statement = await this.money.read(storeId, { from: query.from, to: query.to, days: query.days, groupBy: 'month', compare: false });
    const flow = statement.moneyFlow.courier;
    const courier = flow ? { connected: flow.connected, codCollected: flow.codCollected, fees: flow.fees, net: flow.net, delivered: flow.delivered, returned: flow.returned } : { connected: statement.courier.connected, codCollected: 0, fees: 0, net: 0, delivered: 0, returned: 0 };
    return {
      ...explainMetric(query.metric, statement.total, courier, { from: statement.range.from, to: statement.range.to }, statement.currency),
      revenueTiming: statement.courier.lineModes.revenue,
      courierConnected: statement.courier.connected,
    };
  }
}

export const metricExplainService = new MetricExplainService();
