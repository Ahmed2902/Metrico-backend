import { brainService, type BrainService } from '../business-knowledge/index.js';
import { rightNowService, type RightNowService } from '../shipments/index.js';
import { adEfficiencyPart, cashPart, dataCoveragePart, deliveryPart, healthDelta, healthGroups, healthLabel, healthScore, marginPart, strongestAndRisk } from './health-score.js';
import { moneyService, type MoneyService } from './money.service.js';

export const HEALTH_DAYS = 30;
export const HEALTH_HISTORY_WEEKS = 8;

/** Health score for Home (AHM-297), from the same Money statement the Money screen shows. */
export class HealthScoreService {
  constructor(
    private readonly money: Pick<MoneyService, 'read'> = moneyService,
    private readonly brain: Pick<BrainService, 'read'> = brainService,
    private readonly rightNow: Pick<RightNowService, 'read'> = rightNowService,
  ) {}

  async read(storeId: string) {
    const [statement, brainRead, board, weekly] = await Promise.all([
      this.money.read(storeId, { days: HEALTH_DAYS, groupBy: 'month', compare: true }),
      this.brain.read(storeId),
      this.rightNow.read(storeId).catch(() => null),
      // History is context: a failed read leaves the trend out, never the score.
      this.money.read(storeId, { days: HEALTH_HISTORY_WEEKS * 7 + 6, groupBy: 'week', compare: false }).catch(() => null),
    ]);
    const goals = (brainRead.sections as unknown as Record<string, { value: { targetMarginPercent?: number | null } }>).GOALS?.value;
    const target = goals?.targetMarginPercent ?? null;
    const flow = statement.moneyFlow.courier;
    const onTheRoad = board && board.courierConnected ? onRoadCash(board.groups) : null;
    const parts = [
      marginPart(statement.total, target),
      adEfficiencyPart(statement.total),
      cashPart({ courierConnected: statement.courier.connected, collected: flow ? flow.codCollected : null, onTheRoad }),
      deliveryPart(flow ? { connected: flow.connected, delivered: flow.delivered, returned: flow.returned } : { connected: statement.courier.connected, delivered: 0, returned: 0 }),
      dataCoveragePart(statement.total),
    ];
    const history = (weekly?.buckets ?? [])
      .filter((b) => Date.parse(`${b.to}T00:00:00Z`) - Date.parse(`${b.from}T00:00:00Z`) === 6 * 86_400_000)
      .slice(-HEALTH_HISTORY_WEEKS)
      .map((b) => ({ from: b.from, to: b.to, ...pick(healthScore([marginPart(b.statement, target), adEfficiencyPart(b.statement), dataCoveragePart(b.statement)])) }));
    const overall = healthScore(parts);
    const delta = healthDelta(statement.total, statement.comparison?.total ?? null, target);
    return {
      currency: statement.currency,
      range: statement.range,
      ...overall,
      groups: healthGroups(parts),
      label: healthLabel(overall.score, delta),
      delta,
      deltaNote: 'Change in score against the previous 30 days, counting margin, ad efficiency and data coverage only (cash and delivery are not kept per period).',
      ...strongestAndRisk(parts),
      history,
      historyNote: 'The weekly trend counts margin, ad efficiency and data coverage only; cash and delivery are not kept per week.',
    };
  }
}

const pick = (s: ReturnType<typeof healthScore>) => ({ score: s.score, basedOn: s.basedOn.parts });

/** Cash on delivery still to collect, summed over open parcels. Null (Unknown) when any open parcel has no amount. */
export function onRoadCash(groups: Array<{ group: string; cashToCollect: { amount: number; shipmentsWithoutAmount: number } }>): number | null {
  let total = 0;
  // Parcels coming back will not pay, so they are not cash on the road.
  for (const g of groups.filter((x) => x.group !== 'COMING_BACK')) {
    if (g.cashToCollect.shipmentsWithoutAmount > 0) return null;
    total += g.cashToCollect.amount;
  }
  return total;
}

export const healthScoreService = new HealthScoreService();
