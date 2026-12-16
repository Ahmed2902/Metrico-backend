import { AppError } from '../../errors/app-error.js';
import { brainService, type BrainService } from '../business-knowledge/index.js';
import { DEFAULT_UNFULFILLED_HOURS, needsAttention, unfulfilledCheck } from './needs-attention.js';
import { NeedsAttentionRepository } from './needs-attention.repository.js';

/** The checks behind Home's "Needs attention" list (AHM-314). Read-only; the threshold is the merchant's, set in the Brain, and applies on the next read. */
export class NeedsAttentionService {
  constructor(
    private readonly repository: Pick<NeedsAttentionRepository, 'store' | 'unfulfilled'> = new NeedsAttentionRepository(),
    private readonly brain: Pick<BrainService, 'read'> = brainService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(storeId: string) {
    const store = await this.repository.store(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const brain = await this.brain.read(storeId);
    const goals = (brain.sections as unknown as Record<string, { value: { unfulfilledAfterHours?: number | null } }>).GOALS?.value;
    const hours = goals?.unfulfilledAfterHours ?? DEFAULT_UNFULFILLED_HOURS;
    const now = this.now();
    const found = await this.repository.unfulfilled(storeId, new Date(now.getTime() - hours * 3_600_000), now);
    return needsAttention([
      unfulfilledCheck({ ...found, hours, shopDomain: store.myshopifyDomain }),
      {
        key: 'RISKY_ORDERS',
        state: 'NOT_AVAILABLE',
        reason: 'Shopify’s risk analysis is not synced yet, so orders it flags as high or medium risk cannot be listed.',
      },
    ]);
  }
}

export const needsAttentionService = new NeedsAttentionService();
