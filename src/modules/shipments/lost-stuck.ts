/**
 * Lost and stuck parcels (AHM-293). Pure: shipments, their product cost and a clock go in, a list with the money at stake
 * comes out.
 *
 * - STUCK: an open delivery shipment in one status for longer than that status allows (the thresholds of the courier data-quality
 *   checks, AHM-212).
 * - LOST_OR_DAMAGED: the courier's own status text says lost or damaged. The normalised status has no such value, so this is read
 *   from the text the courier sent. It is built against mocks until a real Bosta account confirms the wording (AHM-204).
 * - Money at stake = product cost + cash that was to be collected. It is Unknown when the product cost is Unknown, never 0.
 *   A prepaid parcel has no cash at stake, which is a known 0. A parcel whose cash nobody gave (`parcelCash`) makes it Unknown too.
 */
import { COURIER_HEALTH_THRESHOLDS } from './courier-health.js';

export type LostStuckKind = 'LOST_OR_DAMAGED' | 'STUCK';

export interface LostStuckShipment {
  id: string;
  trackingNumber: string | null;
  status: string;
  rawStatusLabel: string | null;
  rawState: string | null;
  statusSince: Date;
  codAmount: number | null;
  currencyCode: string | null;
  orderId: string | null;
  orderName: string | null;
  lastEvent: { occurredAt: Date; label: string } | null;
}

export interface LostStuckRow {
  kind: LostStuckKind;
  shipmentId: string;
  orderId: string | null;
  orderName: string | null;
  trackingNumber: string | null;
  status: string;
  courierStatus: string | null;
  daysStuck: number;
  currency: string | null;
  codAmount: number | null;
  /** Product cost of the order. Null when any line has no cost, or the parcel has no linked order. */
  productCost: number | null;
  /** productCost + codAmount, null whenever one of them is null. */
  amountAtStake: number | null;
  lastEvent: { occurredAt: string; label: string } | null;
}

export interface LostStuckTotals {
  parcels: number;
  lostOrDamaged: number;
  stuck: number;
  /** Sum over parcels whose money is known. */
  knownAmountAtStake: number;
  /** Parcels whose money at stake is Unknown. When above 0, the total is a floor, not the amount. */
  unknownParcels: number;
  /** Null when any parcel is Unknown: the total is not known, and is never shown as a smaller number. */
  amountAtStake: number | null;
  currency: string | null;
}

const DAY = 86_400_000;
const LOST_PATTERN = /\b(lost|damag)/i;
const round = (value: number) => Math.round(value * 100) / 100;

export function lostStuckKind(shipment: Pick<LostStuckShipment, 'status' | 'rawStatusLabel' | 'rawState' | 'statusSince'>, now: Date): LostStuckKind | null {
  if (shipment.status === 'DELIVERED' || shipment.status === 'CANCELLED' || shipment.status === 'RETURNED') return null;
  if (LOST_PATTERN.test(shipment.rawStatusLabel ?? '') || LOST_PATTERN.test(shipment.rawState ?? '')) return 'LOST_OR_DAMAGED';
  const limit = COURIER_HEALTH_THRESHOLDS.stuckDays[shipment.status];
  if (limit !== undefined && Math.floor((now.getTime() - shipment.statusSince.getTime()) / DAY) > limit) return 'STUCK';
  return null;
}

export function lostAndStuck(
  shipments: readonly LostStuckShipment[],
  productCosts: ReadonlyMap<string, { total: number | null; currency: string }>,
  now: Date,
): { rows: LostStuckRow[]; totals: LostStuckTotals } {
  const rows: LostStuckRow[] = [];
  for (const s of shipments) {
    const kind = lostStuckKind(s, now);
    if (!kind) continue;
    const cost = s.orderId ? productCosts.get(s.orderId) : undefined;
    // A cost in another currency than the cash is not added to it.
    const sameCurrency = !cost || s.codAmount === null || s.currencyCode === null || cost.currency === s.currencyCode;
    const productCost = cost?.total ?? null;
    const amountAtStake = productCost === null || s.codAmount === null || !sameCurrency ? null : round(productCost + s.codAmount);
    rows.push({
      kind,
      shipmentId: s.id,
      orderId: s.orderId,
      orderName: s.orderName,
      trackingNumber: s.trackingNumber,
      status: s.status,
      courierStatus: s.rawStatusLabel ?? s.rawState,
      daysStuck: Math.max(0, Math.floor((now.getTime() - s.statusSince.getTime()) / DAY)),
      currency: cost?.currency ?? s.currencyCode,
      codAmount: s.codAmount,
      productCost,
      amountAtStake,
      lastEvent: s.lastEvent ? { occurredAt: s.lastEvent.occurredAt.toISOString(), label: s.lastEvent.label } : null,
    });
  }
  // Lost first, then the longest wait.
  rows.sort((a, b) => (a.kind === b.kind ? b.daysStuck - a.daysStuck : a.kind === 'LOST_OR_DAMAGED' ? -1 : 1));
  const known = rows.filter((r) => r.amountAtStake !== null);
  const knownAmountAtStake = round(known.reduce((sum, r) => sum + (r.amountAtStake ?? 0), 0));
  const unknownParcels = rows.length - known.length;
  return {
    rows,
    totals: {
      parcels: rows.length,
      lostOrDamaged: rows.filter((r) => r.kind === 'LOST_OR_DAMAGED').length,
      stuck: rows.filter((r) => r.kind === 'STUCK').length,
      knownAmountAtStake,
      unknownParcels,
      amountAtStake: rows.length > 0 && unknownParcels === 0 ? knownAmountAtStake : rows.length === 0 ? 0 : null,
      currency: rows.find((r) => r.currency)?.currency ?? null,
    },
  };
}
