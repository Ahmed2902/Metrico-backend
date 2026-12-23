import type { FindingDraftSource } from '../intelligence/index.js';
import { returnFindingDrafts } from './return-findings.js';
import { returnsService, type ReturnsService } from './returns.service.js';

/** Raises return findings from the same read the Delivery screen uses (AHM-311). A failed read throws, so the last good findings stay. */
export function createReturnFindingSource(returns: Pick<ReturnsService, 'read'> = returnsService): FindingDraftSource {
  return async (storeId) => {
    const read = await returns.read(storeId, { days: 30 });
    // A read cut at its row limit covers part of the period, so its shares are not compared.
    if (!read.courierConnected || read.mayBeIncomplete) return [];
    return returnFindingDrafts({ window: read.window, previousWindow: read.previousWindow, returns: read });
  };
}
export const returnFindingSource = createReturnFindingSource();
