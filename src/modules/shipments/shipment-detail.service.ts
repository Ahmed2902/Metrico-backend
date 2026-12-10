import { AppError } from '../../errors/app-error.js';
import { ShipmentDetailRepository } from './shipment-detail.repository.js';

const num = (value: { toString(): string } | null) => (value === null ? null : Number(value.toString()));

/**
 * Everything Metrico knows about one courier shipment, for the shipment sidebar: the fields the courier reported
 * (a missing one is `null`, never 0), the status history, the link history and the order it is linked to.
 * No receiver details are stored or returned.
 */
export class ShipmentDetailService {
  constructor(private readonly repository: ShipmentDetailRepository = new ShipmentDetailRepository()) {}

  async read(storeId: string, shipmentId: string) {
    const row = await this.repository.find(storeId, shipmentId);
    if (!row) throw new AppError('Shipment not found', 404, 'SHIPMENT_NOT_FOUND');

    const { linkedOrder, predecessors, events, orderLinks, ...rest } = row;
    return {
      ...rest,
      codAmount: num(row.codAmount),
      shippingFeeAmount: num(row.shippingFeeAmount),
      codFeeAmount: num(row.codFeeAmount),
      linkedOrder: linkedOrder
        ? { id: linkedOrder.id, name: linkedOrder.name, currencyCode: linkedOrder.currencyCode, total: num(linkedOrder.currentTotalAmount), createdAt: linkedOrder.shopifyCreatedAt }
        : null,
      replaces: predecessors,
      replacedBy: row.successorShipmentId,
      // Why a number is missing, in words, so a page never shows a bare dash.
      unknown: {
        shippingFee: row.shippingFeeAmount === null ? 'The courier has not reported a shipping fee for this shipment' : null,
        codAmount: row.codAmount === null ? 'No cash on delivery amount reported (prepaid or not provided)' : null,
        destination: row.destinationCity === null && row.destinationZone === null ? 'The courier did not report a destination' : null,
        order: row.linkedOrderId === null ? 'Not linked to a Shopify order yet' : null,
      },
      statusHistory: events,
      linkHistory: orderLinks,
    };
  }
}

export const shipmentDetailService = new ShipmentDetailService();
