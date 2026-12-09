import { productStockService, type ProductStockService } from '../inventory/index.js';
import type { FindingDraftSource } from '../intelligence/index.js';
import { loadCreativeReads, type CreativeReadsResult } from './creative-reads.js';
import { creativeDrafts } from './creative-rules.js';

interface Deps {
  load?: (storeId: string, now: Date) => Promise<CreativeReadsResult | null>;
  stock?: Pick<ProductStockService, 'read'>;
}

/**
 * Raises the creative findings (AHM-263) from the per-creative reads. A scale is never raised for a creative whose product would
 * run out before a reorder could arrive, so stock is read here the same way the stock × ads rules read it. A failed read throws,
 * so the last good findings stay in place. Registered in `finding-sources.ts`.
 */
export function createCreativeFindingSource(deps: Deps = {}): FindingDraftSource {
  const load = deps.load ?? ((storeId: string, now: Date) => loadCreativeReads(storeId, now));
  const stock = deps.stock ?? productStockService;
  return async (storeId, now) => {
    const loaded = await load(storeId, now);
    if (!loaded || loaded.reads.length === 0) return [];
    const stockBlocked = new Map<string, 'RUNS_OUT' | 'UNKNOWN'>();
    if (loaded.reads.some((read) => read.productId !== null)) {
      const { products } = await stock.read(storeId, now);
      for (const read of loaded.reads) {
        if (read.productId === null) continue;
        const product = products.get(read.productId);
        if (!product || product.state === 'UNKNOWN') stockBlocked.set(read.creativeId, 'UNKNOWN');
        else if (product.atRisk || product.stockOutBeforeRestock) stockBlocked.set(read.creativeId, 'RUNS_OUT');
      }
    }
    return creativeDrafts({ reads: loaded.reads, window: loaded.window, stockBlocked });
  };
}

export const creativeFindingSource = createCreativeFindingSource();
