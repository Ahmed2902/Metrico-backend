import type { FindingDraftSource } from '../intelligence/index.js';
import { deliveryFindingDrafts } from './delivery-health.findings.js';
import { deliveryHealthService, type DeliveryHealthService } from './delivery-health.service.js';

/** The window delivery findings read: the last 7 days against the 7 before. */
export const DELIVERY_FINDINGS_DAYS = 7;

/**
 * Raises delivery findings from the same read the delivery-health API returns (AHM-235). Registered with the findings
 * generator at worker start-up. A failed read throws, so the last good findings stay in place.
 */
export function createDeliveryHealthFindingSource(deps: { health?: Pick<DeliveryHealthService, 'read'> } = {}): FindingDraftSource {
  const health = deps.health ?? deliveryHealthService;
  return async (storeId) => {
    const read = await health.read(storeId, { days: DELIVERY_FINDINGS_DAYS, compare: 'true' });
    return deliveryFindingDrafts({
      range: { from: read.range.from, to: read.range.to },
      previousRange: read.previous?.range ?? null,
      providers: read.providers.map((p) => ({
        provider: p.provider,
        displayLabel: p.displayLabel,
        state: p.state,
        purchases: p.purchases,
        purchaseGap: p.purchaseGap,
        previous: read.previous?.providers.find((q) => q.provider === p.provider) ?? null,
      })),
    });
  };
}
export const deliveryHealthFindingSource = createDeliveryHealthFindingSource();
