import type { FindingDraftSource } from '../intelligence/index.js';
import { courierProductFindingDrafts } from './courier-product-findings.js';
import { courierOutcomesService, type CourierOutcomesService } from './courier-outcomes.service.js';
import { CourierOutcomesRepository } from './courier-outcomes.repository.js';

/** The window the refusal rate is read over. Long enough for the slow parcels to have a final outcome. */
export const COURIER_PRODUCT_FINDINGS_DAYS = 60;

/** Raises refusal findings from the same read the Delivery screen uses (AHM-266). A failed read throws, so the last good findings stay. */
export function createCourierProductFindingSource(
  deps: { outcomes?: Pick<CourierOutcomesService, 'read'>; storeCurrency?: (storeId: string) => Promise<string | null> } = {},
): FindingDraftSource {
  const outcomes = deps.outcomes ?? courierOutcomesService;
  const currencyOf = deps.storeCurrency ?? (async (storeId: string) => (await new CourierOutcomesRepository().storeCurrency(storeId)));
  return async (storeId) => {
    const [read, currency] = await Promise.all([outcomes.read(storeId, { days: COURIER_PRODUCT_FINDINGS_DAYS }), currencyOf(storeId)]);
    if (!currency) return [];
    return courierProductFindingDrafts({ range: { from: read.range.from, to: read.range.to }, currency, summary: read });
  };
}
export const courierProductFindingSource = createCourierProductFindingSource();
