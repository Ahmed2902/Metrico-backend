import { brainService, type BrainService } from '../business-knowledge/index.js';
import type { FindingDraftSource } from '../intelligence/index.js';
import { moneyFindingDrafts } from './money-findings.js';
import { moneyQuerySchema, moneyService, type MoneyService } from './money.service.js';

/** Window the daily money findings read: the last 30 days against the 30 before. */
export const MONEY_FINDINGS_DAYS = 30;

/**
 * Raises Money findings from the same statement the Money screen shows (AHM-185). Registered with the findings
 * generator at worker start-up. A failed read throws, so the last good findings stay in place.
 */
export function createMoneyFindingSource(deps: { money?: Pick<MoneyService, 'read'>; brain?: Pick<BrainService, 'read'> } = {}): FindingDraftSource {
  const money = deps.money ?? moneyService;
  const brain = deps.brain ?? brainService;
  return async (storeId) => {
    const [statement, brainRead] = await Promise.all([
      money.read(storeId, moneyQuerySchema.parse({ days: MONEY_FINDINGS_DAYS, groupBy: 'month', compare: 'true' })),
      brain.read(storeId),
    ]);
    const goals = (brainRead.sections as unknown as Record<string, { value: { targetMarginPercent?: number | null } }>).GOALS?.value;
    return moneyFindingDrafts({
      currency: statement.currency,
      range: { from: statement.range.from, to: statement.range.to },
      total: statement.total,
      comparison: statement.comparison ? { range: statement.comparison.range, total: statement.comparison.total } : null,
      courierMode: statement.courier.mode,
      orders: statement.orders.counted,
      goals: { targetMarginPercent: goals?.targetMarginPercent ?? null },
    });
  };
}
export const moneyFindingSource = createMoneyFindingSource();
