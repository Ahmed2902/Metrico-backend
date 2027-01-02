import { prisma } from '../../lib/prisma.js';
import type { CourierShipment } from '../../generated/prisma/client.js';
import { placedAt } from './shipment-link.repository.js';
import { mentionsInReference, SUGGESTION_MAX_DAYS, type SuggestionOrder, type SuggestionParcel } from './shipment-suggestion.js';

const DAY = 86_400_000;
export const SUGGESTION_ORDER_LIMIT = 2_000;
export const SUGGESTION_PARCEL_LIMIT = 2_000;

const num = (value: { toString(): string } | null) => (value === null ? null : Number(value.toString()));
const parcelSelect = {
  id: true, kind: true, codAmount: true, currencyCode: true, destinationCity: true, destinationZone: true, packageItems: true, orderMentions: true, merchantReference: true, providerCreatedAt: true, createdAt: true,
} as const;
export type SuggestionShipment = Pick<CourierShipment, keyof typeof parcelSelect>;

const parcelOf = (row: SuggestionShipment, refusedOrderIds: ReadonlySet<string>): SuggestionParcel => ({
  id: row.id,
  kind: row.kind,
  at: row.providerCreatedAt ?? row.createdAt,
  codAmount: num(row.codAmount),
  currencyCode: row.currencyCode,
  city: row.destinationCity,
  zone: row.destinationZone,
  items: row.packageItems,
  mentions: [...new Set([...row.orderMentions, ...mentionsInReference(row.merchantReference)])],
  refusedOrderIds,
});

export class ShipmentSuggestionRepository {
  /** The shipments as the rules read them, with the orders a person refused for each or took it off. */
  async parcels(storeId: string, rows: readonly SuggestionShipment[]): Promise<SuggestionParcel[]> {
    const links = await prisma.courierShipmentOrderLink.findMany({
      where: { storeId, shipmentId: { in: rows.map((r) => r.id) }, method: 'MANUAL', action: { in: ['REJECTED', 'UNLINKED'] } },
      select: { shipmentId: true, action: true, orderId: true, evidence: true },
    });
    const refused = new Map<string, Set<string>>();
    for (const link of links) {
      const previous = (link.evidence as { previousOrderId?: unknown } | null)?.previousOrderId;
      const orderId = link.action === 'REJECTED' ? link.orderId : typeof previous === 'string' ? previous : null;
      if (orderId) refused.set(link.shipmentId, (refused.get(link.shipmentId) ?? new Set()).add(orderId));
    }
    return rows.map((row) => parcelOf(row, refused.get(row.id) ?? new Set()));
  }

  findWaiting(storeId: string, shipmentIds: string[]) {
    return prisma.courierShipment.findMany({ where: { storeId, id: { in: shipmentIds }, linkedOrderId: null, successorShipmentId: null }, select: parcelSelect });
  }

  /** Orders that cost what one of the parcels collects, or whose number is written on one, placed shortly before it. */
  async orders(storeId: string, parcels: readonly SuggestionParcel[]): Promise<SuggestionOrder[]> {
    const names = [...new Set(parcels.flatMap((p) => p.mentions.flatMap((m) => [m, `#${m}`])))];
    const totals = this.totals(parcels);
    if (names.length === 0 && totals.length === 0) return [];
    const times = parcels.map((p) => p.at.getTime());
    const from = new Date(Math.min(...times) - (SUGGESTION_MAX_DAYS + 1) * DAY);
    const to = new Date(Math.max(...times) + 3 * DAY);
    const rows = await prisma.order.findMany({
      where: {
        storeId, isTest: false, cancelledAt: null,
        AND: [
          { OR: [{ shopifyCreatedAt: { gte: from, lte: to } }, { processedAt: { gte: from, lte: to } }] },
          { OR: [...(names.length > 0 ? [{ name: { in: names, mode: 'insensitive' as const } }] : []), ...totals.map((t) => ({ currentTotalAmount: { gt: t - 1, lt: t + 1 } }))] },
        ],
      },
      orderBy: { shopifyCreatedAt: 'desc' },
      take: SUGGESTION_ORDER_LIMIT,
      select: {
        id: true, name: true, shopifyCreatedAt: true, processedAt: true, currentTotalAmount: true, currencyCode: true, displayFinancialStatus: true, currentSubtotalLineItemsQuantity: true,
        region: { select: { regionKey: true, rawCity: true } },
        courierShipments: { where: { successorShipmentId: null, kind: { in: ['FORWARD', 'EXCHANGE'] }, status: { not: 'CANCELLED' } }, select: { id: true }, take: 1 },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      placedAt: placedAt(r),
      total: num(r.currentTotalAmount),
      currencyCode: r.currencyCode,
      partlySettled: ['PARTIALLY_PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(r.displayFinancialStatus ?? ''),
      regionKey: r.region?.regionKey ?? null,
      city: r.region?.rawCity ?? null,
      items: r.currentSubtotalLineItemsQuantity,
      hasParcel: r.courierShipments.length > 0,
    }));
  }

  /** Other waiting parcels that could belong to the same orders. */
  async rivals(storeId: string, parcels: readonly SuggestionParcel[]): Promise<SuggestionShipment[]> {
    const totals = this.totals(parcels);
    const mentions = [...new Set(parcels.flatMap((p) => p.mentions))];
    if (totals.length === 0 && mentions.length === 0) return [];
    return prisma.courierShipment.findMany({
      where: {
        storeId, linkedOrderId: null, successorShipmentId: null, kind: { in: ['FORWARD', 'EXCHANGE'] }, status: { not: 'CANCELLED' },
        OR: [
          ...totals.map((t) => ({ codAmount: { gt: t - 2, lt: t + 2 } })),
          ...(mentions.length > 0 ? [{ orderMentions: { hasSome: mentions } }, ...mentions.map((m) => ({ merchantReference: { contains: m } }))] : []),
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: SUGGESTION_PARCEL_LIMIT,
      select: parcelSelect,
    });
  }

  private totals(parcels: readonly SuggestionParcel[]) {
    return [...new Set(parcels.flatMap((p) => (p.codAmount !== null && p.codAmount > 0 ? [p.codAmount] : [])))];
  }
}

export const shipmentSuggestionRepository = new ShipmentSuggestionRepository();
