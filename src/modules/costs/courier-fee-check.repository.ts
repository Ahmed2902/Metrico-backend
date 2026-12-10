import { prisma } from '../../lib/prisma.js';
import { EGYPT_GOVERNORATES } from '../regions/index.js';
import type { FeeShipment } from './courier-fee-check.js';

const REGION_NAMES = new Map(EGYPT_GOVERNORATES.map((g) => [`EG-${g.code}`, g.name]));
const num = (value: { toString(): string } | null) => (value === null ? null : Number(value.toString()));
/** The most shipments one check reads. A store beyond it is told the check covered the newest ones. */
export const FEE_CHECK_LIMIT = 5_000;

export class CourierFeeCheckRepository {
  /** Live shipments (not replaced, not cancelled) created in the window, with the order and region each is linked to. */
  async shipments(storeId: string, from: Date, to: Date): Promise<FeeShipment[]> {
    const rows = await prisma.courierShipment.findMany({
      where: {
        storeId,
        successorShipmentId: null,
        status: { not: 'CANCELLED' },
        createdAt: { gte: from, lte: to },
        OR: [{ shippingFeeAmount: { not: null } }, { codFeeAmount: { not: null } }],
      },
      orderBy: { createdAt: 'desc' },
      take: FEE_CHECK_LIMIT,
      select: {
        id: true, trackingNumber: true, kind: true, status: true, createdAt: true, shippingFeeAmount: true, codFeeAmount: true, codAmount: true, currencyCode: true, linkedOrderId: true,
        linkedOrder: { select: { name: true, region: { select: { regionKey: true } } } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      trackingNumber: r.trackingNumber,
      kind: r.kind,
      status: r.status,
      createdAt: r.createdAt,
      shippingFee: num(r.shippingFeeAmount),
      codFee: num(r.codFeeAmount),
      codAmount: num(r.codAmount),
      currencyCode: r.currencyCode,
      orderId: r.linkedOrderId,
      orderName: r.linkedOrder?.name ?? null,
      regionKey: r.linkedOrder?.region?.regionKey ?? null,
      regionName: r.linkedOrder?.region?.regionKey ? (REGION_NAMES.get(r.linkedOrder.region.regionKey) ?? null) : null,
    }));
  }
}
