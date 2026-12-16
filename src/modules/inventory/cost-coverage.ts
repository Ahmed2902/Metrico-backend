import { valuationService } from './valuation.service.js';

/** Stock units whose product cost is known, for the Brain coverage meter (AHM-291). */
export async function inventoryCostCoverage(storeId: string): Promise<{ unitCoverage: number | null; unitsUnknownCost: number }> {
  const valuation = await valuationService.read(storeId, { limit: 1 });
  return { unitCoverage: valuation.totals.coverage.unitCoverage, unitsUnknownCost: valuation.totals.coverage.unitsUnknownCost };
}
