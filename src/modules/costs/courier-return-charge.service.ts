import { courierReturnEventId, CourierReturnChargeRepository } from './courier-return-charge.repository.js';
import { returnsService, type ReturnsService } from './returns.service.js';

export { courierReturnEventId };

/**
 * Turns the fee the courier charged for a parcel that came back into a RETURN_SHIPPING return-loss cost (AHM-266).
 *
 * Only a return leg that has actually come back is charged, and only when the courier gave both the fee and its currency:
 * a missing figure stays missing, it is never guessed. The cost is recognised on the day the courier says the parcel came
 * back. Idempotent: the event id is the shipment, so a second run finds the cost and does nothing.
 */
export class CourierReturnChargeService {
  constructor(
    private readonly repository: Pick<CourierReturnChargeRepository, 'pendingLegs'> = new CourierReturnChargeRepository(),
    private readonly returns: Pick<ReturnsService, 'recordCourierCharge'> = returnsService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Records up to `limit` costs and returns how many were new. */
  async sweep(limit = 200): Promise<number> {
    const legs = await this.repository.pendingLegs(limit);
    let recorded = 0;
    for (const leg of legs) {
      const when = leg.returnedAt ?? this.now();
      const { created } = await this.returns.recordCourierCharge(leg.storeId, {
        orderId: leg.orderId,
        eventId: courierReturnEventId(leg.shipmentId),
        component: 'RETURN_SHIPPING',
        amount: leg.fee,
        currencyCode: leg.currencyCode,
        reference: `Courier return fee, parcel ${leg.trackingNumber ?? leg.shipmentId}`,
        attachedTo: leg.shipmentId,
        incurredAt: when,
        confirmedAt: when,
      });
      if (created) recorded += 1;
    }
    return recorded;
  }
}

export const courierReturnChargeService = new CourierReturnChargeService();
