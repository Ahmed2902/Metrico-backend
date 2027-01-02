import { AppError } from '../../errors/app-error.js';
import { logger } from '../../lib/logger.js';
import { trackingKey } from '../../lib/tracking-key.js';
import { featureFlagService, TRACKING_NUMBER_MATCH } from '../feature-flags/index.js';
import { registerOrderObserver, registerShipmentObserver, type SavedOrder } from '../integrations/index.js';
import { deriveOrderOutcome } from './order-outcome.js';
import { decideMatch, normalizeReference, shipmentReferenceForms, shopHandleOf, type MatchDecision } from './shipment-matching.js';
import { shipmentLinkRepository, type ShipmentLinkRepository } from './shipment-link.repository.js';
import { shipmentSuggestionService, type ShipmentSuggestionService } from './shipment-suggestion.service.js';

export type MatchResult = MatchDecision['outcome'] | 'ALREADY_LINKED' | 'MANUAL_HISTORY' | 'NOT_FOUND' | 'RACE';

export class ShipmentLinkService {
  constructor(
    private readonly repository: ShipmentLinkRepository = shipmentLinkRepository,
    private readonly suggestions: Pick<ShipmentSuggestionService, 'forShipments'> = shipmentSuggestionService,
    private readonly flags: Pick<typeof featureFlagService, 'isEnabled'> = featureFlagService,
  ) {}

  /** Read-only decision, so a person can see why a shipment is waiting. */
  async explain(storeId: string, shipmentId: string): Promise<MatchResult> {
    const result = await this.consider(storeId, shipmentId);
    return typeof result === 'string' ? result : result.decision.outcome;
  }

  /** The decision for a shipment automation may link, or the reason it may not. */
  private async consider(storeId: string, shipmentId: string) {
    const shipment = await this.repository.findShipment(storeId, shipmentId);
    if (!shipment) return 'NOT_FOUND' as const;
    if (shipment.linkedOrderId) return 'ALREADY_LINKED' as const;
    const { handled, refusedOrderIds } = await this.repository.personDecisions(shipmentId);
    if (handled) return 'MANUAL_HISTORY' as const;

    const key = trackingKey(shipment.trackingNumber);
    const shopHandle = shipment.merchantReference ? shopHandleOf(await this.repository.myshopifyDomain(storeId)) : null;
    const reference = normalizeReference(shipment.merchantReference, shopHandle);
    const [orders, others, tracking] = await Promise.all([
      reference ? this.repository.ordersByReference(storeId, reference) : [],
      reference ? this.repository.otherShipmentsWithReference(storeId, shipment.id, reference, shopHandle) : 0,
      key ? this.byTracking(storeId, shipment.id, shipment.trackingNumber!, key) : undefined,
    ]);
    const decision = decideMatch({
      reference, orders, otherShipmentsWithReference: others, tracking, refusedOrderIds,
      parcelAt: shipment.providerCreatedAt ?? shipment.statusOccurredAt,
    });
    return { decision, evidence: { ...(reference ? { reference } : {}), ...(tracking?.orders.length ? { trackingNumber: key! } : {}) } };
  }

  private async byTracking(storeId: string, shipmentId: string, trackingNumber: string, key: string) {
    const orders = await this.repository.ordersByTracking(storeId, key);
    if (orders.length === 0 || !(await this.flags.isEnabled(storeId, TRACKING_NUMBER_MATCH))) return undefined;
    return { orders, otherShipments: await this.repository.otherShipmentsWithTracking(storeId, shipmentId, trackingNumber, key) };
  }

  /** Automatic link, only on an exact unique identifier. Never relinks a shipment a person has handled. */
  async autoMatch(storeId: string, shipmentId: string): Promise<MatchResult> {
    const result = await this.consider(storeId, shipmentId);
    if (typeof result === 'string') return result;
    const { decision, evidence } = result;
    if (decision.outcome !== 'LINK') return decision.outcome;
    const written = await this.repository.writeLink({
      storeId,
      shipmentId,
      expectCurrent: null,
      orderId: decision.orderId,
      method: 'AUTO_EXACT',
      actorUserId: null,
      reason: null,
      evidence: { ...evidence, matchedOn: decision.field },
    });
    return written ? 'LINK' : 'RACE';
  }

  /** An order was saved: its parcel may be here already, or its tracking number is new. */
  async matchOrder(storeId: string, order: SavedOrder): Promise<number> {
    const store = await this.repository.courierStore(storeId);
    if (!store) return 0;
    const handle = shopHandleOf(store.myshopifyDomain);
    const reference = normalizeReference(order.name);
    const numericId = /(\d+)$/.exec(order.shopifyOrderId)?.[1];
    const references = [reference, numericId].flatMap((value) => (value ? shipmentReferenceForms(value, handle) : []));
    const pending = await this.repository.pendingForOrder(storeId, references, order.trackingNumbers);
    let linked = 0;
    for (const { id } of pending) if ((await this.autoMatch(storeId, id)) === 'LINK') linked += 1;
    return linked;
  }

  /** Retries shipments that were waiting, for example because their order had not synced yet. */
  async matchPending(storeId: string, limit = 1000) {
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
    const suggested = await this.suggestions.forShipments(storeId, page.rows);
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
        codAmount: row.codAmount === null ? null : Number(row.codAmount),
        currencyCode: row.currencyCode,
        destinationCity: row.destinationCity,
        createdAtCourier: row.providerCreatedAt,
        // Orders that look right but are not proven. They count nowhere until a person confirms one.
        suggestions: suggested.get(row.id) ?? [],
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

// Shopify saved an order; link a parcel that was waiting for it. A failure never reaches the import.
registerOrderObserver(async (storeId, order) => {
  await shipmentLinkService.matchOrder(storeId, order);
});
