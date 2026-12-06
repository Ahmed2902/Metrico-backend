import { prisma } from '../../lib/prisma.js';
import type { CourierFeeKind, CourierFeeShipment } from './courier-fee-resolver.js';

const num = (value: { toString(): string } | null) => (value === null ? null : Number(value.toString()));

/** The shipments each order is currently linked to, with the fees the courier reported (AHM-211). Reads only. */
export class CourierFeeRepository {
  async shipmentsByOrder(storeId: string, orderIds: string[]): Promise<Map<string, CourierFeeShipment[]>> {
    const byOrder = new Map<string, CourierFeeShipment[]>();
    if (orderIds.length === 0) return byOrder;
    const rows = await prisma.courierShipment.findMany({
      where: { storeId, linkedOrderId: { in: orderIds } },
      select: { id: true, provider: true, kind: true, status: true, shippingFeeAmount: true, codFeeAmount: true, currencyCode: true, successorShipmentId: true, linkedOrderId: true },
      orderBy: { createdAt: 'asc' },
    });
    for (const row of rows) {
      const list = byOrder.get(row.linkedOrderId!) ?? [];
      list.push({
        shipmentId: row.id,
        provider: row.provider,
        kind: row.kind as CourierFeeKind,
        status: row.status,
        shippingFee: num(row.shippingFeeAmount),
        codFee: num(row.codFeeAmount),
        currencyCode: row.currencyCode,
        superseded: row.successorShipmentId !== null,
      });
      byOrder.set(row.linkedOrderId!, list);
    }
    return byOrder;
  }
}
