import type { FindingDraftSource } from '../intelligence/index.js';
import { courierFeeFindingDrafts, COURIER_FEE_FINDINGS_DAYS } from './courier-fee-findings.js';
import { courierFeeCheckService, type CourierFeeCheckService } from './courier-fee-check.service.js';
import { CourierRateCardRepository } from './courier-rate-card.repository.js';

/** Raises the overcharge finding from the same read Data quality uses (AHM-275). A failed read throws, so the last good finding stays. */
export function createCourierFeeFindingSource(
  deps: { check?: Pick<CourierFeeCheckService, 'read'>; storeCurrency?: (storeId: string) => Promise<string | null> } = {},
): FindingDraftSource {
  const check = deps.check ?? courierFeeCheckService;
  const currencyOf = deps.storeCurrency ?? (async (storeId: string) => (await new CourierRateCardRepository().storeInfo(storeId))?.currencyCode ?? null);
  return async (storeId) => {
    const [read, currency] = await Promise.all([check.read(storeId, { days: COURIER_FEE_FINDINGS_DAYS }), currencyOf(storeId)]);
    if (!currency || read.state !== 'CHECKED') return [];
    return courierFeeFindingDrafts({ range: { from: read.range.from, to: read.range.to }, currency, flags: read.flags });
  };
}
export const courierFeeFindingSource = createCourierFeeFindingSource();
