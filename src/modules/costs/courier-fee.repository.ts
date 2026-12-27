import { prisma } from '../../lib/prisma.js';
import { feeCost } from './fee-vat.js';
import type { CourierFeeKind, CourierFeeShipment } from './courier-fee-resolver.js';

const num = (value: { toString(): string } | null) => (value === null ? null : Number(value.toString()));

/** The shipments each order is currently linked to, with the fees the courier reported (AHM-211), as a cost: with or without their VAT (docs/VAT.md). Reads only. */
export class CourierFeeRepository {
  async shipmentsByOrder(storeId: string, orderIds: string[]): Promise<Map<string, CourierFeeShipment[]>> {
    const byOrder = new Map<string, CourierFeeShipment[]>();
    if (orderIds.length === 0) return byOrder;
    const rows = await prisma.courierShipment.findMany({
      where: { storeId, linkedOrderId: { in: orderIds } },
      select: { id: true, provider: true, kind: true, status: true, shippingFeeAmount: true, codFeeAmount: true, currencyCode: true, successorShipmentId: true, linkedOrderId: true, connection: { select: { feeVat: true, feeVatPercent: true } }, store: { select: { getsVatBack: true } } },
      orderBy: { createdAt: 'asc' },
    });
    for (const row of rows) {
      const cost = (fee: number | null) => (fee === null ? null : feeCost(fee, { vat: row.connection.feeVat, percent: num(row.connection.feeVatPercent) }, row.store.getsVatBack));
      const list = byOrder.get(row.linkedOrderId!) ?? [];
      list.push({
        shipmentId: row.id,
        provider: row.provider,
        kind: row.kind as CourierFeeKind,
        status: row.status,
        shippingFee: cost(num(row.shippingFeeAmount)),
        codFee: cost(num(row.codFeeAmount)),
        currencyCode: row.currencyCode,
        superseded: row.successorShipmentId !== null,
      });
      byOrder.set(row.linkedOrderId!, list);
    }
    return byOrder;
  }
}
