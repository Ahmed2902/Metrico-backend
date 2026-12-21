import { analyticsWorkspace, productLeaderboardService } from '../analytics/index.js';
import { brainService } from '../business-knowledge/index.js';
import { memoryService } from '../memory/index.js';
import { courierModeService, deliveryService } from '../delivery/index.js';
import { reviewDecisions, reviewDrivers, reviewGoals, reviewMetrics, reviewProducts, type ReviewPart } from './review-section.js';

type Range = { from: string; to: string; days: number };
type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function part<T>(read: () => Promise<T>): Promise<ReviewPart<T>> {
  try {
    return { available: true, data: await read() };
  } catch (error) {
    return { available: false, reason: error instanceof Error ? error.message.slice(0, 200) : 'Could not be read' };
  }
}
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** The review section: reads only, over the report's own period, with the period before it as the comparison. */
export async function produceReview(storeId: string, range: Range) {
  const query = { days: range.days, from: range.from, to: range.to } as never;
  const frequency = range.days >= 28 ? 'MONTHLY' : range.days === 1 ? 'DAILY' : 'WEEKLY';
  const [overview, products, brain, delivery, memory] = await Promise.all([
    part(() => analyticsWorkspace.overview(storeId, query) as unknown as Promise<Raw>),
    part(() => productLeaderboardService.read(storeId, { ...(query as object), limit: 100 } as never) as unknown as Promise<Raw>),
    part(async () => {
      const goals = ((await brainService.read(storeId)).sections as unknown as Raw).GOALS?.value ?? {};
      return { targetRoas: num(goals.targetRoas), monthlyRevenueTarget: num(goals.monthlyRevenueTarget) };
    }),
    part(async () => {
      if ((await courierModeService.get(storeId)) !== 'bosta') return { state: 'NEEDS_COURIER', reason: 'Connect a courier to see delivered orders, refusals and courier costs.' };
      return { state: 'AVAILABLE', ...((await deliveryService.overview(storeId, range)).courier as Raw) };
    }),
    part(async () => reviewDecisions((await memoryService.list(storeId, { includeArchived: false, limit: 100, offset: 0 })).items as Raw[], range)),
  ]);

  const headline = overview.available ? reviewMetrics(overview.data.metrics) : null;
  const roas = headline?.find((m) => m.key === 'blendedRoas')?.value ?? null;
  const revenue = headline?.find((m) => m.key === 'revenue')?.value ?? null;
  const productView = products.available ? reviewProducts((products.data.items ?? []) as Raw[]) : null;
  return {
    period: { from: range.from, to: range.to, days: range.days, frequency },
    currency: overview.available ? (overview.data.currency as string) : null,
    headline: headline ?? { unavailable: overview.available ? null : overview.reason },
    why: headline ? reviewDrivers(headline) : [],
    topProducts: productView ? productView.top : { unavailable: products.available ? null : products.reason },
    watchlist: productView ? productView.watch : { unavailable: products.available ? null : products.reason },
    goals: brain.available ? reviewGoals({ ...brain.data, roas, revenue, days: range.days, frequency }) : { unavailable: brain.reason },
    decisions: memory.available ? memory.data : { unavailable: memory.reason },
    delivery: delivery.available ? delivery.data : { state: 'UNAVAILABLE', reason: delivery.reason },
  };
}
