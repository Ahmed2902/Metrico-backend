import { AppError } from '../../errors/app-error.js';
import { costService, paymentFeeService, shippingCostService } from '../costs/index.js';
import { shipmentLinkService } from '../shipments/index.js';
import { shopifyReadService } from '../shopify/index.js';
import { OrderDetailRepository } from './order-detail.repository.js';
import { customerKind, orderFlags, section } from './order-detail.js';

export class OrderDetailService {
  constructor(private readonly repository: OrderDetailRepository = new OrderDetailRepository()) {}

  /**
   * One call for the order sidebar. The Shopify order is required (404 without it); every other section is read
   * independently, so one failing source shows as Unavailable with its reason instead of hiding the rest.
   */
  async read(storeId: string, orderId: string) {
    const order = await shopifyReadService.getOrder(storeId, orderId);
    const extras = await this.repository.extras(storeId, orderId);
    if (!extras) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');

    const [costs, shipping, paymentFees, courier] = await Promise.all([
      section(() => costService.orderCosts(storeId, orderId)),
      section(() => shippingCostService.orderShipping(storeId, orderId)),
      section(() => paymentFeeService.orderFees(storeId, orderId)),
      section(() => shipmentLinkService.orderShipments(storeId, orderId)),
    ]);
    const hasShipment = courier.state === 'AVAILABLE' && courier.data.shipments.length > 0;

    return {
      order,
      costs,
      shipping,
      paymentFees,
      courier: extras.courierConnected
        ? courier
        : { state: 'UNAVAILABLE' as const, code: 'NEEDS_COURIER', reason: 'No courier is connected, so there is no delivery outcome for this order' },
      customer: { ...extras.customer, ...customerKind(extras.customer) },
      region: extras.region
        ? { state: 'AVAILABLE' as const, data: extras.region }
        : { state: 'UNAVAILABLE' as const, code: 'REGION_NOT_CAPTURED', reason: 'The shipping region has not been captured for this order (region capture is off or the order is not synced yet)' },
      flags: orderFlags({
        isTest: order.isTest,
        isB2B: extras.isB2B,
        cancelledAt: order.cancelledAt,
        financialStatus: order.displayFinancialStatus,
        fulfilmentStatus: order.displayFulfillmentStatus,
        hasShipment,
        courierConnected: extras.courierConnected,
        refundedQuantity: extras.refundedQuantity,
        regionStatus: extras.region?.status ?? null,
      }),
    };
  }
}

export const orderDetailService = new OrderDetailService();
