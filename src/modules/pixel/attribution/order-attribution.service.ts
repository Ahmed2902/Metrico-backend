import { AppError } from '../../../errors/app-error.js';
import { ATTRIBUTION_SOURCE, DEFAULT_LOOKBACK_DAYS, attributionWindow, computeOrderAttribution, versionReason } from './order-attribution.model.js';
import { OrderAttributionRepository, type OrderForAttribution, type StoredEvidenceVersion } from './order-attribution.repository.js';

export type RecomputeOutcome = { orderId: string; outcome: 'WRITTEN' | 'UNCHANGED' | 'ORDER_NOT_FOUND' | 'RACED'; version: number | null };

const DAY_MS = 86_400_000;

/** Keeps a versioned record of why each order was attributed the way it was (AHM-193). */
export class OrderAttributionService {
  constructor(
    private readonly repository: Pick<OrderAttributionRepository, 'findOrder' | 'linkedVisitorIds' | 'touchesFor' | 'linkedOrdersOfVisitor' | 'latestVersion' | 'versions' | 'appendVersion'> = new OrderAttributionRepository(),
    private readonly now: () => Date = () => new Date(),
    private readonly lookbackDays: number = DEFAULT_LOOKBACK_DAYS,
  ) {}

  /**
   * Recomputes one order from the touches stored right now. Writes a new version only when the evidence changed, so
   * calling it again is safe. The previous version is kept and marked superseded, never edited.
   */
  async recompute(storeId: string, orderId: string, known?: OrderForAttribution): Promise<RecomputeOutcome> {
    const order = known ?? (await this.repository.findOrder(storeId, orderId));
    if (!order) return { orderId, outcome: 'ORDER_NOT_FOUND', version: null };
    const { sessionIds, visitorIds } = await this.repository.linkedVisitorIds(storeId, order.id);
    const window = attributionWindow(order.placedAt, this.lookbackDays);
    const touches = await this.repository.touchesFor(storeId, { sessionIds, visitorIds, ...window });
    const next = computeOrderAttribution({ orderPlacedAt: order.placedAt, lookbackDays: this.lookbackDays, touches });

    const previous = await this.repository.latestVersion(storeId, order.id);
    if (previous && previous.result.inputHash === next.inputHash) return { orderId: order.id, outcome: 'UNCHANGED', version: previous.version };
    // An order with no linked session and no touches has nothing to explain yet; do not write an empty first version.
    if (!previous && next.touches.length === 0 && sessionIds.length === 0) return { orderId: order.id, outcome: 'UNCHANGED', version: null };

    const written = await this.repository.appendVersion(storeId, order.id, previous?.version ?? 0, next, versionReason(previous?.result ?? null, next), this.now());
    return written ? { orderId: order.id, outcome: 'WRITTEN', version: written.version } : { orderId: order.id, outcome: 'RACED', version: null };
  }

  /**
   * A session was rebuilt (a new or late event arrived). Every order of that visitor that the session's time range
   * could reach is recomputed. Failures are returned, not thrown: attribution evidence must never break session
   * materialization.
   */
  async recomputeForSession(storeId: string, session: { visitorId: string | null; orderId: string | null; startedAt: Date; endedAt: Date }): Promise<RecomputeOutcome[]> {
    const outcomes: RecomputeOutcome[] = [];
    const seen = new Set<string>();
    const run = async (orderId: string, known?: OrderForAttribution) => {
      if (seen.has(orderId)) return;
      seen.add(orderId);
      try {
        outcomes.push(await this.recompute(storeId, orderId, known));
      } catch {
        outcomes.push({ orderId, outcome: 'RACED', version: null });
      }
    };
    if (session.orderId) await run(session.orderId);
    if (session.visitorId) {
      // A touch at time t can influence an order placed between t and t + lookback.
      const from = new Date(session.startedAt.getTime() - 10 * 60_000);
      const to = new Date(session.endedAt.getTime() + this.lookbackDays * DAY_MS);
      for (const order of await this.repository.linkedOrdersOfVisitor(storeId, session.visitorId, from, to)) await run(order.id, order);
    }
    return outcomes;
  }

  /** Current attribution and every earlier version of one order, with the first-party label. */
  async read(storeId: string, orderId: string) {
    const order = await this.repository.findOrder(storeId, orderId);
    if (!order) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');
    const versions = await this.repository.versions(storeId, orderId);
    const current = versions.at(-1) ?? null;
    return {
      orderId,
      source: ATTRIBUTION_SOURCE,
      state: current ? ('RECORDED' as const) : ('NOT_RECORDED' as const),
      current: current ? presentVersion(current) : null,
      versions: versions.map(presentVersion).reverse(),
      providerReported: {
        included: false,
        note: 'Ad platforms report their own conversions per ad. Those numbers are separate from this evidence and are never merged into it.',
      },
      notes: [
        'Built from the touches the Metrico Pixel saw before the order, inside the lookback window. Click IDs are not stored here, only which kinds were present.',
        current ? null : 'No attribution evidence has been recorded for this order yet. It needs a linked storefront session.',
      ].filter((n): n is string => n !== null),
    };
  }
}

function presentVersion(v: StoredEvidenceVersion) {
  return {
    version: v.version,
    reason: v.reason,
    computedAt: v.computedAt.toISOString(),
    supersededAt: v.supersededAt?.toISOString() ?? null,
    model: v.result.model,
    modelVersion: v.result.modelVersion,
    lookbackDays: v.result.lookbackDays,
    orderPlacedAt: v.result.orderPlacedAt,
    state: v.result.state,
    channel: v.result.channel,
    provider: v.result.provider,
    paid: v.result.paid,
    basis: v.result.basis,
    winningIndex: v.result.winningIndex,
    touches: v.result.touches,
  };
}

export const orderAttributionService = new OrderAttributionService();
