import { AppError } from '../../errors/app-error.js';
import { logger } from '../../lib/logger.js';
import { registerShipmentObserver } from '../integrations/index.js';
import { deriveOrderOutcome } from './order-outcome.js';
import { decideMatch, normalizeReference, shopHandleOf, type MatchDecision } from './shipment-matching.js';
import { shipmentLinkRepository, type ShipmentLinkRepository } from './shipment-link.repository.js';

export type MatchResult = MatchDecision['outcome'] | 'ALREADY_LINKED' | 'MANUAL_HISTORY' | 'NOT_FOUND' | 'RACE';

export class ShipmentLinkService {
  constructor(private readonly repository: ShipmentLinkRepository = shipmentLinkRepository) {}

  /** Read-only decision, so a person can see why a shipment is waiting. */
  async explain(storeId: string, shipmentId: string): Promise<MatchResult> {
    const shipment = await this.repository.findShipment(storeId, shipmentId);
    if (!shipment) return 'NOT_FOUND';
    if (shipment.linkedOrderId) return 'ALREADY_LINKED';
    if (await this.repository.hasManualHistory(shipmentId)) return 'MANUAL_HISTORY';
    return (await this.decide(storeId, shipment)).decision.outcome;
  }

  private async decide(storeId: string, shipment: { id: string; merchantReference: string | null }) {
    const shopHandle = shipment.merchantReference ? shopHandleOf(await this.repository.myshopifyDomain(storeId)) : null;
    const reference = normalizeReference(shipment.merchantReference, shopHandle);
    if (!reference) return { reference, decision: decideMatch({ reference: null, orders: [], otherShipmentsWithReference: 0 }) };
    const [orders, others] = await Promise.all([
      this.repository.ordersByReference(storeId, reference),
      this.repository.otherShipmentsWithReference(storeId, shipment.id, reference, shopHandle),
    ]);
    return { reference, decision: decideMatch({ reference, orders, otherShipmentsWithReference: others }) };
  }

  /** Automatic link, only on an exact unique reference. Never relinks a shipment a person has handled. */
  async autoMatch(storeId: string, shipmentId: string): Promise<MatchResult> {
    const shipment = await this.repository.findShipment(storeId, shipmentId);
    if (!shipment) return 'NOT_FOUND';
    if (shipment.linkedOrderId) return 'ALREADY_LINKED';
    if (await this.repository.hasManualHistory(shipmentId)) return 'MANUAL_HISTORY';
    const { reference, decision } = await this.decide(storeId, shipment);
    if (decision.outcome !== 'LINK') return decision.outcome;
    const written = await this.repository.writeLink({
      storeId,
      shipmentId,
      expectCurrent: null,
      orderId: decision.orderId,
      method: 'AUTO_EXACT',
      actorUserId: null,
      reason: null,
      evidence: { reference, matchedOn: decision.field },
    });
    return written ? 'LINK' : 'RACE';
  }

  /** Retries shipments that were waiting, for example because their order had not synced yet. */
  async matchPending(storeId: string, limit = 100) {
    const pending = await this.repository.pendingForMatching(storeId, limit);
    let linked = 0;
    for (const { id } of pending) if ((await this.autoMatch(storeId, id)) === 'LINK') linked += 1;
    return { checked: pending.length, linked };
  }

  async link(storeId: string, shipmentId: string, orderId: string, actorUserId: string, reason: string) {
    const shipment = await this.repository.findShipment(storeId, shipmentId);
    if (!shipment) throw new AppError('Shipment not found', 404, 'SHIPMENT_NOT_FOUND');
    if (!(await this.repository.findOrder(storeId, orderId))) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');
    if (shipment.linkedOrderId === orderId) throw new AppError('Shipment is already linked to this order', 409, 'ALREADY_LINKED');
    const written = await this.repository.writeLink({
      storeId,
      shipmentId,
      expectCurrent: shipment.linkedOrderId,
      orderId,
      method: 'MANUAL',
      actorUserId,
      reason,
      evidence: shipment.linkedOrderId ? { previousOrderId: shipment.linkedOrderId } : {},
    });
    if (!written) throw new AppError('The shipment changed while you were linking it. Reload and try again.', 409, 'LINK_CONFLICT');
    return this.repository.findShipment(storeId, shipmentId);
  }

  async unlink(storeId: string, shipmentId: string, actorUserId: string, reason: string) {
    const shipment = await this.repository.findShipment(storeId, shipmentId);
    if (!shipment) throw new AppError('Shipment not found', 404, 'SHIPMENT_NOT_FOUND');
    if (!shipment.linkedOrderId) throw new AppError('Shipment is not linked to an order', 409, 'NOT_LINKED');
    const written = await this.repository.writeLink({
      storeId,
      shipmentId,
      expectCurrent: shipment.linkedOrderId,
      orderId: null,
      method: 'MANUAL',
      actorUserId,
      reason,
      evidence: { previousOrderId: shipment.linkedOrderId },
    });
    if (!written) throw new AppError('The shipment changed while you were unlinking it. Reload and try again.', 409, 'LINK_CONFLICT');
    return this.repository.findShipment(storeId, shipmentId);
  }

  async unmatched(storeId: string, limit: number, cursor?: string) {
    const [page, total] = await Promise.all([this.repository.listUnmatched(storeId, limit, cursor), this.repository.countUnmatched(storeId)]);
    const items = await Promise.all(
      page.rows.map(async (row) => ({
        id: row.id,
        providerShipmentId: row.providerShipmentId,
        trackingNumber: row.trackingNumber,
        merchantReference: row.merchantReference,
        kind: row.kind,
        status: row.status,
        statusOccurredAt: row.statusOccurredAt,
        // Why it is waiting, so the merchant knows whether to link it or wait for the order to sync.
        waitingBecause: await this.explain(storeId, row.id),
      })),
    );
    return { items, nextCursor: page.nextCursor, total };
  }

  /** The order's delivery outcome and its shipments (SHP-06/07). */
  async orderShipments(storeId: string, orderId: string) {
    if (!(await this.repository.findOrder(storeId, orderId))) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');
    const shipments = await this.repository.shipmentsForOrder(storeId, orderId);
    return { orderId, ...deriveOrderOutcome(shipments), shipments };
  }

  async history(storeId: string, shipmentId: string) {
    if (!(await this.repository.findShipment(storeId, shipmentId))) {
      throw new AppError('Shipment not found', 404, 'SHIPMENT_NOT_FOUND');
    }
    return this.repository.history(storeId, shipmentId);
  }
}

export const shipmentLinkService = new ShipmentLinkService();

// A courier reports a changed shipment; try the exact match right away. A failure never reaches the courier.
registerShipmentObserver(async (storeId, shipmentId) => {
  try {
    await shipmentLinkService.autoMatch(storeId, shipmentId);
  } catch (error) {
    logger.warn({ message: error instanceof Error ? error.message : 'auto-match failed' }, 'Shipment auto-match failed');
  }
});
