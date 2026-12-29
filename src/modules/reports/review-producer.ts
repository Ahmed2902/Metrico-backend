import { analyticsWorkspace, productLeaderboardService } from '../analytics/index.js';
import { moneyService } from '../business-performance/index.js';
import { advisorFeedService, brainService } from '../business-knowledge/index.js';
import { memoryService } from '../memory/index.js';
import { courierModeService, deliveryService } from '../delivery/index.js';
import { addDateDays } from '../../lib/store-dates.js';
import { reviewActions, reviewCompared, reviewComparison, reviewDecisions, reviewDelivery, reviewDrivers, reviewGoals, reviewMetrics, reviewProducts, reviewProfit, type ReviewPart } from './review-section.js';

const ACTIONS_SHOWN = 3;
export type Range = { from: string; to: string; days: number };
type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function part<T>(read: () => Promise<T>): Promise<ReviewPart<T>> {
  try {
    return { available: true, data: await read() };
  } catch (error) {
    return { available: false, reason: error instanceof Error ? error.message.slice(0, 200) : 'Could not be read' };
  }
}
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** The period before: the calendar month before for a whole month, otherwise the same number of days just before. */
export function periodBefore(range: Range): { from: string; to: string } {
  const to = addDateDays(range.from, -1);
  const wholeMonth = range.from.endsWith('-01') && addDateDays(range.to, 1).endsWith('-01') && range.from.slice(0, 7) === range.to.slice(0, 7);
  return { from: wholeMonth ? `${to.slice(0, 7)}-01` : addDateDays(to, -(range.days - 1)), to };
}
async function profit(storeId: string, range: Range) {
  const read = ({ from, to }: { from: string; to: string }) => moneyService.read(storeId, { from, to, days: range.days, groupBy: 'month', compare: false });
  const [current, previous] = await Promise.all([read(range), read(periodBefore(range))]);
  return { currency: current.currency, orders: { current: current.total.orders, previous: previous.total.orders }, statement: reviewProfit(current, previous) };
}

export const frequencyOf = (range: Range) => (range.days >= 28 ? ('MONTHLY' as const) : range.days === 1 ? ('DAILY' as const) : ('WEEKLY' as const));

/** The profit statement of the period alone: the Money page's own answer, as the review shows it. */
export async function produceMoney(storeId: string, range: Range) {
  const [{ currency, orders, statement }, firstOrderDay] = await Promise.all([profit(storeId, range), moneyService.firstOrderDay(storeId)]);
  const comparison = reviewComparison(periodBefore(range), firstOrderDay, frequencyOf(range), orders);
  return { currency, comparison, ...statement, lines: statement.lines.map(reviewCompared(comparison)), netProfit: reviewCompared(comparison)(statement.netProfit) };
}

/** The review section: reads only, over the report's own period, with the period before it as the comparison. */
export async function produceReview(storeId: string, range: Range) {
  const before = periodBefore(range);
  // The same period before for every part: a month is compared with the whole month before it, not with the 30 days before.
  const query = { days: range.days, from: range.from, to: range.to, compareTo: before } as never;
  const frequency = frequencyOf(range);
  const [overview, products, brain, delivery, memory, money, actions, firstOrderDay] = await Promise.all([
    part(() => analyticsWorkspace.overview(storeId, query)),
    part(() => productLeaderboardService.read(storeId, { ...(query as object), limit: 100 } as never) as unknown as Promise<Raw>),
    part(async () => {
      const goals = ((await brainService.read(storeId)).sections as unknown as Raw).GOALS?.value ?? {};
      return { targetRoas: num(goals.targetRoas), monthlyRevenueTarget: num(goals.monthlyRevenueTarget) };
    }),
    part(async () => {
      if ((await courierModeService.get(storeId)) !== 'bosta') return { state: 'NEEDS_COURIER', reason: 'Connect a courier to see delivered orders, refusals and courier costs.' };
      const { courier } = await deliveryService.overview(storeId, range);
      return { state: 'AVAILABLE', summary: courier.outcomes ? reviewDelivery(courier.outcomes) : null, ...courier };
    }),
    part(async () => reviewDecisions((await memoryService.list(storeId, { includeArchived: false, limit: 100, offset: 0 })).items as Raw[], range)),
    part(() => profit(storeId, range)),
    part(async () => reviewActions((await advisorFeedService.top(storeId, { limit: ACTIONS_SHOWN })).items as Raw[])),
    moneyService.firstOrderDay(storeId).catch(() => null),
  ]);

  const comparison = reviewComparison(before, firstOrderDay, frequency, money.available ? money.data.orders : null);
  const compared = reviewCompared(comparison);
  const headline = overview.available ? reviewMetrics(overview.data.metrics).map(compared) : null;
  // With sales counted on delivery, the period's orders are the ones placed: a different figure, so it has a different name.
  if (money.available && money.data.statement.notes.length > 0) headline?.filter((m) => m.key === 'revenue').forEach((m) => (m.label = 'Sales placed'));
  const roas = headline?.find((m) => m.key === 'blendedRoas')?.value ?? null;
  const revenue = headline?.find((m) => m.key === 'revenue')?.value ?? null;
  const productView = products.available ? reviewProducts((products.data.items ?? []) as Raw[], products.data.revenueBasis === 'DELIVERED') : null;
  return {
    period: { from: range.from, to: range.to, days: range.days, frequency },
    comparison,
    currency: overview.available ? overview.data.currency : null,
    // The profit section answers this one in full, on the same basis as Money. Two profit figures in one email would contradict each other.
    headline: (money.available ? headline?.filter((m) => m.key !== 'contributionAfterAds') : headline) ?? { unavailable: overview.available ? null : overview.reason },
    profit: money.available ? { ...money.data.statement, lines: money.data.statement.lines.map(compared), netProfit: compared(money.data.statement.netProfit) } : { unavailable: money.reason },
    /** What to do next. The Advisor's list when the report is made, not of the period. */
    actions: actions.available ? actions.data : { unavailable: actions.reason },
    why: [...(comparison.note ? [comparison.note] : []), ...(headline ? reviewDrivers(headline) : [])],
    topProducts: productView ? productView.top.map((p) => (comparison.complete ? p : { ...p, changePct: null })) : { unavailable: products.available ? null : products.reason },
    watchlist: productView ? productView.watch : { unavailable: products.available ? null : products.reason },
    goals: brain.available ? reviewGoals({ ...brain.data, roas, revenue, days: range.days, frequency }) : { unavailable: brain.reason },
    decisions: memory.available ? memory.data : { unavailable: memory.reason },
    delivery: delivery.available ? delivery.data : { state: 'UNAVAILABLE', reason: delivery.reason },
  };
}
