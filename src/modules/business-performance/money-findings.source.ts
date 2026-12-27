import { brainService, type BrainService } from '../business-knowledge/index.js';
import type { FindingDraftSource } from '../intelligence/index.js';
import { moneyFindingDrafts } from './money-findings.js';
import { moneyQuerySchema, moneyService, type MoneyService } from './money.service.js';

/** Window the daily money findings read: the last 30 days against the 30 before. */
export const MONEY_FINDINGS_DAYS = 30;
/** Weeks of history the trend rules read (AHM-247). */
export const MONEY_HISTORY_WEEKS = 8;

/**
 * Raises Money findings from the same statement the Money screen shows (AHM-185). Registered with the findings
 * generator at worker start-up. A failed read throws, so the last good findings stay in place.
 */
export function createMoneyFindingSource(deps: { money?: Pick<MoneyService, 'read'>; brain?: Pick<BrainService, 'read'> } = {}): FindingDraftSource {
  const money = deps.money ?? moneyService;
  const brain = deps.brain ?? brainService;
  return async (storeId) => {
    const [statement, brainRead, weekly] = await Promise.all([
      money.read(storeId, moneyQuerySchema.parse({ days: MONEY_FINDINGS_DAYS, groupBy: 'month', compare: 'true' })),
      brain.read(storeId),
      // History is optional context: a failed or truncated read leaves the trend rules silent, never the whole run.
      money.read(storeId, moneyQuerySchema.parse({ days: MONEY_HISTORY_WEEKS * 7 + 6, groupBy: 'week', compare: 'false' })).catch(() => null),
    ]);
    const history =
      weekly && !(weekly.dataQuality ?? []).some((item) => item.code === 'ORDERS_TRUNCATED')
        ? (weekly.buckets ?? [])
            .filter((bucket) => Date.parse(`${bucket.to}T00:00:00Z`) - Date.parse(`${bucket.from}T00:00:00Z`) === 6 * 86_400_000)
            .slice(-MONEY_HISTORY_WEEKS)
            .map((bucket) => ({ from: bucket.from, to: bucket.to, statement: bucket.statement }))
        : [];
    const goals = (brainRead.sections as unknown as Record<string, { value: { targetMarginPercent?: number | null; targetCostPerOrder?: number | null } }>).GOALS?.value;
    return moneyFindingDrafts({
      currency: statement.currency,
      range: { from: statement.range.from, to: statement.range.to },
      total: statement.total,
      comparison: statement.comparison ? { range: statement.comparison.range, total: statement.comparison.total } : null,
      history,
      courierMode: statement.courier.mode,
      orders: statement.orders.counted,
      goals: { targetMarginPercent: goals?.targetMarginPercent ?? null, targetCostPerOrder: goals?.targetCostPerOrder ?? null },
    });
  };
}
export const moneyFindingSource = createMoneyFindingSource();
