import type { BrainService } from './brain.service.js';
import { brainCoverage, type BrainSectionValues, type CostCoverageInput } from './brain-coverage.js';

/** Product-cost coverage of the stock in hand. Supplied by the caller (the inventory module owns it), so this module does not depend on it. */
export type CostCoverageReader = (storeId: string) => Promise<CostCoverageInput | null>;

/** The Brain's completeness and its open questions (AHM-291). Read-only. */
export class BrainCoverageService {
  constructor(
    private readonly brain: Pick<BrainService, 'read'>,
    private readonly costs: CostCoverageReader,
  ) {}

  async read(storeId: string) {
    const [brain, costs] = await Promise.all([this.brain.read(storeId), this.costs(storeId).catch(() => null)]);
    const sections = Object.fromEntries(Object.entries(brain.sections).map(([key, section]) => [key, (section as { value: unknown }).value])) as BrainSectionValues;
    return brainCoverage(sections, costs);
  }
}
